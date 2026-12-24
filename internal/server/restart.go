package server

import (
	"net"
	"net/http"
	"net/netip"
	"strings"

	"github.com/markport/markport/internal/restart"
	"github.com/markport/markport/internal/update"
)

type RestartControl struct {
	Endpoint   restart.Endpoint
	CanStop    bool
	ManagerID  string
	AccessCode string
}

type restartManagement struct {
	ID     string `json:"id"`
	Access string `json:"access"`
}

func (s *Server) management(r *http.Request) *restartManagement {
	if s.Restart == nil || s.Restart.ManagerID == "" || s.Restart.AccessCode == "" {
		return nil
	}
	if r.Header.Get("Forwarded") != "" || r.Header.Get("X-Forwarded-For") != "" ||
		r.Header.Get("X-Forwarded-Host") != "" || r.Header.Get("X-Forwarded-Proto") != "" {
		return nil
	}
	peer, err := netip.ParseAddrPort(r.RemoteAddr)
	if err != nil {
		return nil
	}
	host, _, err := net.SplitHostPort(r.Host)
	if err != nil {
		host = r.Host
	}
	address, _ := netip.ParseAddr(host)
	if address.IsLoopback() || strings.EqualFold(host, "localhost") {
		if peer.Addr().Unmap().IsLoopback() {
			return &restartManagement{ID: s.Restart.ManagerID, Access: "local"}
		}
		return nil
	}
	// A published container port can have a different external IPv4 address.
	// It still requires the per-launch code and the exact browser origin.
	if address.Is4() && (address.IsGlobalUnicast() || address.IsLinkLocalUnicast()) {
		return &restartManagement{ID: s.Restart.ManagerID, Access: "code"}
	}
	return nil
}

func (s *Server) restartServer(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Cache-Control", "no-store")
	management := s.management(r)
	if management == nil {
		http.NotFound(w, r)
		return
	}
	if r.Method != http.MethodPost {
		w.Header().Set("Allow", http.MethodPost)
		http.Error(w, "method not allowed", http.StatusMethodNotAllowed)
		return
	}
	if r.Header.Get("Origin") != "http://"+r.Host || r.Header.Get("Content-Type") != "application/json" {
		http.Error(w, "Requires a same-origin request.", http.StatusForbidden)
		return
	}
	if management.Access == "code" && !restart.MatchSecret(r.Header.Get("X-Markport-Control"), s.Restart.AccessCode) {
		http.Error(w, "Enter the server management code from the Markport terminal.", http.StatusForbidden)
		return
	}
	request, err := restart.ReadRequest(http.MaxBytesReader(w, r.Body, 4096))
	if err != nil || !validRestartRequest(request) {
		http.Error(w, "invalid restart request", http.StatusBadRequest)
		return
	}
	if request.Action == "authorize" {
		jsonReply(w, http.StatusOK, restart.Reply{State: "authorized"})
		return
	}
	request.Action = "relay-" + request.Action
	result, err := s.Restart.Endpoint.Call(r.Context(), request)
	if err != nil {
		http.Error(w, "Cannot contact the Markport launcher.", http.StatusServiceUnavailable)
		return
	}
	status := http.StatusOK
	if result.State == "pending" && request.Action == "relay-start" {
		status = http.StatusAccepted
	}
	jsonReply(w, status, result)
}

func validRestartRequest(r restart.Request) bool {
	switch r.Action {
	case "authorize":
		return r.Target == "" && r.Operation == "" && r.Version == ""
	case "check", "stop":
		return restart.ValidID(r.Target) && r.Operation == "" && r.Version == ""
	case "start":
		return restart.ValidID(r.Target) && restart.ValidID(r.Operation) && len(r.Version) <= 128 && update.StableVersion(r.Version)
	case "status":
		return restart.ValidID(r.Operation) && r.Target == "" && r.Version == ""
	default:
		return false
	}
}
