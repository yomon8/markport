// Package restart defines the local control protocol shared by launchers and workers.
package restart

import (
	"bytes"
	"context"
	"crypto/ecdsa"
	"crypto/elliptic"
	"crypto/rand"
	"crypto/sha256"
	"crypto/subtle"
	"crypto/tls"
	"crypto/x509"
	"encoding/hex"
	"encoding/json"
	"errors"
	"io"
	"math/big"
	"net"
	"net/http"
	"time"
)

const BrowserPath = "/api/server-restart"

type Request struct {
	Action    string `json:"action"`
	Target    string `json:"target,omitempty"`
	Version   string `json:"version,omitempty"`
	Operation string `json:"operation,omitempty"`
}

type Reply struct {
	State     string `json:"state"`
	Current   string `json:"current,omitempty"`
	Installed string `json:"installed,omitempty"`
	Message   string `json:"message,omitempty"`
}

func Failed(message string) Reply { return Reply{State: "failed", Message: message} }

func ValidID(s string) bool { return validHex(s, 16) }

func RandomID(size int) string {
	b := make([]byte, size)
	_, _ = rand.Read(b)
	return hex.EncodeToString(b)
}

func validHex(s string, size int) bool {
	if len(s) != size*2 {
		return false
	}
	for _, c := range s {
		if !(c >= '0' && c <= '9' || c >= 'a' && c <= 'f') {
			return false
		}
	}
	return true
}

func MatchSecret(got, expected string) bool {
	return expected != "" && subtle.ConstantTimeCompare([]byte(got), []byte(expected)) == 1
}

func ReadRequest(r io.Reader) (Request, error) {
	d := json.NewDecoder(r)
	d.DisallowUnknownFields()
	var request Request
	if err := d.Decode(&request); err != nil {
		return Request{}, err
	}
	if d.Decode(new(any)) != io.EOF {
		return Request{}, errors.New("expected one JSON object")
	}
	return request, nil
}

// Endpoint holds no secrets because the registry can be inside a browsed
// directory. Socket/pipe permissions authorize the peer and the pin confirms
// the launcher identity even if a stale endpoint is claimed by another process.
type Endpoint struct {
	Address string `json:"address"`
	Pin     string `json:"pin"`
}

func (e Endpoint) Valid() bool {
	return validAddress(e.Address) && validHex(e.Pin, 32)
}

func (e Endpoint) Call(ctx context.Context, request Request) (Reply, error) {
	if !e.Valid() {
		return Reply{}, errors.New("invalid local control endpoint")
	}
	transport := &http.Transport{
		DialContext: func(ctx context.Context, _, _ string) (net.Conn, error) {
			return dialLocal(ctx, e.Address)
		},
		TLSClientConfig: &tls.Config{
			MinVersion: tls.VersionTLS13,
			// Only a pin from the private registry is trusted, not the system CA pool.
			InsecureSkipVerify: true,
			VerifyConnection: func(c tls.ConnectionState) error {
				if len(c.PeerCertificates) != 1 {
					return errors.New("invalid local control certificate")
				}
				sum := sha256.Sum256(c.PeerCertificates[0].Raw)
				if !MatchSecret(hex.EncodeToString(sum[:]), e.Pin) {
					return errors.New("local control certificate changed")
				}
				return nil
			},
		},
	}
	defer transport.CloseIdleConnections()
	client := &http.Client{Transport: transport, Timeout: 15 * time.Second, CheckRedirect: func(*http.Request, []*http.Request) error {
		return http.ErrUseLastResponse
	}}
	body, err := json.Marshal(request)
	if err != nil {
		return Reply{}, err
	}
	r, err := http.NewRequestWithContext(ctx, http.MethodPost, "https://markport.local/", bytes.NewReader(body))
	if err != nil {
		return Reply{}, err
	}
	r.Header.Set("Content-Type", "application/json")
	response, err := client.Do(r)
	if err != nil {
		return Reply{}, err
	}
	defer response.Body.Close()
	if response.StatusCode != http.StatusOK {
		return Reply{}, errors.New("local control request rejected")
	}
	var reply Reply
	err = json.NewDecoder(io.LimitReader(response.Body, 4096)).Decode(&reply)
	return reply, err
}

func Listen(handler func(context.Context, Request) Reply) (Endpoint, func(), error) {
	key, err := ecdsa.GenerateKey(elliptic.P256(), rand.Reader)
	if err != nil {
		return Endpoint{}, nil, err
	}
	template := &x509.Certificate{SerialNumber: big.NewInt(1)}
	der, err := x509.CreateCertificate(rand.Reader, template, template, &key.PublicKey, key)
	if err != nil {
		return Endpoint{}, nil, err
	}
	listener, cleanup, err := listenLocal()
	if err != nil {
		return Endpoint{}, nil, err
	}
	sum := sha256.Sum256(der)
	e := Endpoint{Address: listener.Addr().String(), Pin: hex.EncodeToString(sum[:])}
	s := &http.Server{
		ReadHeaderTimeout: 2 * time.Second,
		ReadTimeout:       3 * time.Second,
		WriteTimeout:      15 * time.Second,
		TLSConfig: &tls.Config{MinVersion: tls.VersionTLS13, Certificates: []tls.Certificate{
			{Certificate: [][]byte{der}, PrivateKey: key},
		}},
		Handler: http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			if r.Method != http.MethodPost || r.URL.Path != "/" {
				http.Error(w, "local control request rejected", http.StatusForbidden)
				return
			}
			request, err := ReadRequest(http.MaxBytesReader(w, r.Body, 4096))
			if err != nil {
				http.Error(w, "invalid request", http.StatusBadRequest)
				return
			}
			w.Header().Set("Content-Type", "application/json")
			_ = json.NewEncoder(w).Encode(handler(r.Context(), request))
		}),
	}
	done := make(chan struct{})
	go func() {
		defer close(done)
		_ = s.ServeTLS(listener, "", "")
	}()
	return e, func() {
		// A stop request waits for worker exit. Let the handler finish
		// writing its reply before the launcher closes the control socket.
		ctx, cancel := context.WithTimeout(context.Background(), 2*time.Second)
		defer cancel()
		if s.Shutdown(ctx) != nil {
			_ = s.Close()
		}
		<-done
		cleanup()
	}, nil
}
