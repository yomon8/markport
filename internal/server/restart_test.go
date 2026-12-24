package server

import (
	"context"
	"encoding/json"
	"net"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/markport/markport/internal/discovery"
	"github.com/markport/markport/internal/restart"
)

func TestBrowserRestartRequiresDirectManagementGrant(t *testing.T) {
	app, _ := newTestServer(t)
	app.Host = "0.0.0.0"
	app.Version = "v1.2.3"
	key := restart.RandomID(8)
	calls := make(chan restart.Request, 16)
	endpoint, stop, err := restart.Listen(func(_ context.Context, request restart.Request) restart.Reply {
		calls <- request
		return restart.Reply{State: "available", Installed: "v1.2.4"}
	})
	if err != nil {
		t.Fatal(err)
	}
	defer stop()
	app.Restart = &RestartControl{Endpoint: endpoint, CanStop: true, ManagerID: restart.RandomID(16), AccessCode: key}
	stopBody := `{"action":"stop","target":"` + restart.RandomID(16) + `"}`
	for _, tc := range []struct {
		name, method, host, peer, local, origin, key, forwarded string
		body                                                    string
		code                                                    int
	}{
		{"loopback without code", "POST", "localhost:3000", "127.0.0.1", "127.0.0.1", "http://localhost:3000", "", "", "", 200},
		{"missing origin", "POST", "localhost:3000", "127.0.0.1", "127.0.0.1", "", key, "", "", 403},
		{"cross origin", "POST", "localhost:3000", "127.0.0.1", "127.0.0.1", "http://localhost:4000", key, "", "", 403},
		{"LAN claiming localhost", "POST", "localhost:3000", "192.0.2.1", "192.0.2.2", "http://localhost:3000", key, "", "", 404},
		{"published LAN address", "POST", "192.0.2.3:3000", "192.0.2.1", "192.0.2.2", "http://192.0.2.3:3000", key, "", "", 200},
		{"LAN without grant", "POST", "192.0.2.2:3000", "192.0.2.1", "192.0.2.2", "http://192.0.2.2:3000", "", "", "", 403},
		{"LAN cross origin", "POST", "192.0.2.2:3000", "192.0.2.1", "192.0.2.2", "http://192.0.2.3:3000", key, "", "", 403},
		{"LAN forwarded", "POST", "192.0.2.2:3000", "192.0.2.1", "192.0.2.2", "http://192.0.2.2:3000", key, "192.0.2.1", "", 404},
		{"get", "GET", "localhost:3000", "127.0.0.1", "127.0.0.1", "http://localhost:3000", key, "", "", 405},
		{"reject path", "POST", "localhost:3000", "127.0.0.1", "127.0.0.1", "http://localhost:3000", key, "", `{"action":"check","path":"other"}`, 400},
		{"local admin", "POST", "localhost:3000", "127.0.0.1", "127.0.0.1", "http://localhost:3000", key, "", "", 200},
		{"LAN admin", "POST", "192.0.2.2:3000", "192.0.2.1", "192.0.2.2", "http://192.0.2.2:3000", key, "", "", 200},
		{"LAN wrong code", "POST", "192.0.2.2:3000", "192.0.2.1", "192.0.2.2", "http://192.0.2.2:3000", "bad", "", `{"action":"authorize"}`, 403},
		{"stop without code", "POST", "192.0.2.2:3000", "192.0.2.1", "192.0.2.2", "http://192.0.2.2:3000", "", "", stopBody, 403},
		{"stop cross origin", "POST", "localhost:3000", "127.0.0.1", "127.0.0.1", "http://localhost:4000", key, "", stopBody, 403},
		{"stop by PID", "POST", "localhost:3000", "127.0.0.1", "127.0.0.1", "http://localhost:3000", "", "", `{"action":"stop","target":"1234"}`, 400},
		{"LAN stop", "POST", "192.0.2.2:3000", "192.0.2.1", "192.0.2.2", "http://192.0.2.2:3000", key, "", stopBody, 200},
		{"LAN unlock", "POST", "192.0.2.2:3000", "192.0.2.1", "192.0.2.2", "http://192.0.2.2:3000", key, "", `{"action":"authorize"}`, 200},
	} {
		t.Run(tc.name, func(t *testing.T) {
			body := tc.body
			if body == "" {
				body = `{"action":"check","target":"` + app.InstanceID() + `"}`
			}
			r := requestOnInterface(tc.method, tc.host, restart.BrowserPath, tc.peer, tc.local, body)
			r.Header.Set("Origin", tc.origin)
			r.Header.Set("Content-Type", "application/json")
			r.Header.Set("X-Markport-Control", tc.key)
			if tc.forwarded != "" {
				r.Header.Set("X-Forwarded-For", tc.forwarded)
			}
			w := httptest.NewRecorder()
			app.ServeHTTP(w, r)
			if w.Code != tc.code {
				t.Fatalf("got HTTP %d, want %d: %s", w.Code, tc.code, w.Body.String())
			}
		})
	}
	if len(calls) != 5 {
		t.Fatalf("expected five relayed operations, got %d", len(calls))
	}
	for range 4 {
		if got := <-calls; got.Action != "relay-check" || got.Target != app.InstanceID() {
			t.Fatalf("unexpected relay: %+v", got)
		}
	}

	if got := <-calls; got.Action != "relay-stop" || !restart.ValidID(got.Target) {
		t.Fatalf("unexpected stop relay: %+v", got)
	}

	for _, tc := range []struct {
		host, peer, local, access string
	}{
		{"localhost:3000", "127.0.0.1", "127.0.0.1", "local"},
		{"192.0.2.2:3000", "192.0.2.1", "192.0.2.2", "code"},
		{"192.0.2.3:3000", "192.0.2.1", "192.0.2.2", "code"},
		{"localhost:3000", "192.0.2.1", "192.0.2.2", ""},
	} {
		r := requestOnInterface(http.MethodGet, tc.host, "/api/info", tc.peer, tc.local, "")
		w := httptest.NewRecorder()
		app.ServeHTTP(w, r)
		var info struct {
			Management *restartManagement
			Instances  []discovery.Instance
		}
		if err := json.Unmarshal(w.Body.Bytes(), &info); err != nil || len(info.Instances) != 1 {
			t.Fatal("invalid server info", err)
		}
		if strings.Contains(w.Body.String(), key) || strings.Contains(w.Body.String(), endpoint.Pin) {
			t.Fatal("server info exposed a management credential")
		}
		canManage := tc.access != ""
		if info.Instances[0].StopID != "" || canManage != (info.Management != nil) || canManage != (info.Instances[0].RestartID == app.InstanceID()) {
			t.Fatal("restart capability did not match the connection")
		}
		if canManage && (info.Management.ID != app.Restart.ManagerID || info.Management.Access != tc.access) {
			t.Fatal("wrong browser management mode")
		}
	}

	app.Version = "dev"
	infoRequest := requestOnInterface(http.MethodGet, "localhost:3000", "/api/info", "127.0.0.1", "127.0.0.1", "")
	infoResponse := httptest.NewRecorder()
	app.ServeHTTP(infoResponse, infoRequest)
	var devInfo struct {
		Management *restartManagement
		Instances  []discovery.Instance
	}
	if err := json.Unmarshal(infoResponse.Body.Bytes(), &devInfo); err != nil || devInfo.Management == nil ||
		len(devInfo.Instances) != 1 || devInfo.Instances[0].RestartID != "" {
		t.Fatalf("a dev manager should not be a restart target: %s", infoResponse.Body)
	}

	// A restartable worker may still be selected by another manager, but its
	// own UI must not become a manager unless its launcher opted in.
	app.Restart.ManagerID = ""
	r := requestOnInterface(http.MethodPost, "localhost:3000", restart.BrowserPath, "127.0.0.1", "127.0.0.1", `{"action":"authorize"}`)
	r.Header.Set("Origin", "http://localhost:3000")
	r.Header.Set("Content-Type", "application/json")
	w := httptest.NewRecorder()
	app.ServeHTTP(w, r)
	if w.Code != http.StatusNotFound {
		t.Fatalf("browser management without opt-in returned %d", w.Code)
	}
}

func requestOnInterface(method, host, path, peer, local, body string) *http.Request {
	ctx := context.WithValue(context.Background(), http.LocalAddrContextKey, &net.TCPAddr{IP: net.ParseIP(local), Port: 3000})
	r := httptest.NewRequestWithContext(ctx, method, "http://"+host+path, strings.NewReader(body))
	r.RemoteAddr = net.JoinHostPort(peer, "1234")
	return r
}

func TestStopRequiresLauncherSupport(t *testing.T) {
	app, _ := newTestServer(t)
	app.Version = "v1.2.3"
	app.Restart = &RestartControl{}
	other := func() discovery.Instance {
		return discovery.Link(app.instanceRecord(), discovery.Info{}, false, "localhost")
	}
	if got := other(); got.StopID != "" || got.RestartID == "" {
		t.Fatalf("old launcher should only support restart: %+v", got)
	}
	app.Restart.CanStop = true
	if got := other(); got.StopID != app.InstanceID() || got.RestartID == "" {
		t.Fatalf("missing stable capabilities: %+v", got)
	}
}
