package server

import (
	"context"
	"net/http"
	"os"
	"time"

	"github.com/markport/markport/internal/discovery"
	"github.com/markport/markport/internal/gitdiff"
	"github.com/markport/markport/internal/update"
)

func (s *Server) instanceRecord() discovery.Record {
	record := discovery.Record{ID: s.instance, PID: os.Getpid(), Host: s.Host, Port: s.Port}
	if s.Restart != nil && update.StableVersion(s.Version) {
		record.Control = &s.Restart.Endpoint
	}
	if s.Restart != nil && s.Restart.CanStop {
		record.StopControl = &s.Restart.Endpoint
	}
	return record
}

func (s *Server) InstanceID() string { return s.instance }

// RegisterInstance is called before serving requests and returns shutdown cleanup.
func (s *Server) RegisterInstance() (func(), error) {
	registry, err := discovery.Default()
	s.Registry = registry
	if err == nil {
		var cleanup func()
		cleanup, err = registry.Register(s.instanceRecord())
		if err == nil {
			return cleanup, nil
		}
	}
	s.DiscoveryError = "Cannot register this Markport for discovery."
	return nil, err
}

func (s *Server) instanceInfo(ctx context.Context, includeBranch bool) discovery.Info {
	info := discovery.Info{RootPath: s.Files.Path, Version: s.Version}
	if includeBranch {
		// Leave time for the discovery probe to receive a reply even when Git is slow.
		ctx, cancel := context.WithTimeout(ctx, 200*time.Millisecond)
		defer cancel()
		info.Branch = gitdiff.Branch(ctx, s.Files.Path)
	}
	return info
}

func (s *Server) serverInfo(w http.ResponseWriter, r *http.Request) {
	info := s.instanceInfo(r.Context(), true)
	self := s.instanceRecord()
	instances := []discovery.Instance{discovery.Link(self, info, true, r.Host)}
	discoveryError := s.DiscoveryError
	if s.Registry != nil {
		var err error
		instances, err = s.Registry.List(r.Context(), self, info, r.Host)
		if err != nil {
			discoveryError = "Cannot load the complete server list. Please try again."
		}
	}
	management := s.management(r)
	for i := range instances {
		if management == nil {
			instances[i].RestartID = ""
		}
		if management == nil || !s.Restart.CanStop {
			instances[i].StopID = ""
		}
	}
	w.Header().Set("Cache-Control", "no-store")
	jsonReply(w, http.StatusOK, struct {
		discovery.Info
		WorkingDirectory string               `json:"workingDirectory"`
		PID              int                  `json:"pid"`
		Instances        []discovery.Instance `json:"instances"`
		InstancesError   string               `json:"instancesError,omitempty"`
		Management       *restartManagement   `json:"management,omitempty"`
	}{info, s.WorkingDirectory, self.PID, instances, discoveryError, management})
}
