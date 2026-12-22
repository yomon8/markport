package cli

import (
	"context"
	"errors"
	"fmt"
	"io"
	"net"
	"net/http"
	"os"
	"os/signal"
	"strconv"
	"syscall"
	"time"

	"github.com/markport/markport/internal/files"
	"github.com/markport/markport/internal/server"
)

const shutdownTimeout = 5 * time.Second

type serving struct {
	app          *server.Server
	http         *http.Server
	cancelHTTP   context.CancelFunc
	serveDone    chan error
	watchErrors  <-chan error
	stopWatching context.CancelFunc
	unregister   func()
	stderr       io.Writer
}

func prepareServing(o Options, cwd string, control *server.RestartControl, stderr io.Writer) (*serving, error) {
	store, err := files.New(o.Directory)
	if err != nil {
		return nil, err
	}
	if o.AutoPort {
		o.Port = 0
	}
	app, err := server.New(store, o.Host, o.Port)
	if err != nil {
		_ = store.Close()
		return nil, err
	}
	app.UI = o.UI
	app.Title, app.WorkingDirectory, app.Version, app.Restart = o.Title, cwd, Version, control
	return &serving{app: app, stderr: stderr}, nil
}

func (s *serving) activate() error {
	if s.http != nil {
		return errors.New("the server is already running")
	}
	listener, err := net.Listen("tcp", net.JoinHostPort(s.app.Host, strconv.Itoa(s.app.Port)))
	if err != nil {
		return err
	}
	if s.app.Port == 0 {
		s.app.Port = listener.Addr().(*net.TCPAddr).Port
	}
	if s.stopWatching == nil {
		base, cancel := context.WithCancel(context.Background())
		s.stopWatching = cancel
		s.watchErrors = s.app.StartWatch(base)
		cleanup, err := s.app.RegisterInstance()
		if err != nil {
			fmt.Fprintf(s.stderr, "Warning: Markport instance discovery unavailable: %v\n", err)
		} else {
			s.unregister = cleanup
		}
	}
	base, cancel := context.WithCancel(context.Background())
	s.cancelHTTP = cancel
	s.http = &http.Server{Handler: s.app, BaseContext: func(net.Listener) context.Context { return base }}
	s.serveDone = make(chan error, 1)
	go func(httpServer *http.Server, done chan<- error) {
		done <- httpServer.Serve(listener)
		close(done)
	}(s.http, s.serveDone)
	return nil
}

// pause releases the HTTP port but retains the old process, file store, watch
// and registry entry so the launcher can resume it if the new worker fails.
func (s *serving) pause() {
	if s.http == nil {
		return
	}
	s.cancelHTTP()
	ctx, stop := context.WithTimeout(context.Background(), shutdownTimeout)
	defer stop()
	if err := s.http.Shutdown(ctx); err != nil {
		fmt.Fprintln(s.stderr, err)
		_ = s.http.Close()
	}
	<-s.serveDone
	s.http, s.serveDone = nil, nil
}

func (s *serving) close() {
	s.pause()
	if s.unregister != nil {
		s.unregister()
	}
	if s.stopWatching != nil {
		s.stopWatching()
		s.app.StopWatch()
	}
	_ = s.app.Files.Close()
}

func (s *serving) reportWatchError(err error, ok bool) {
	if !ok {
		s.watchErrors = nil
	} else if err != nil {
		fmt.Fprintf(s.stderr, "Warning: file watching unavailable; using polling: %v\n", err)
	}
}

func processContext() (context.Context, context.CancelFunc) {
	return signal.NotifyContext(context.Background(), os.Interrupt, syscall.SIGTERM)
}

func servingURL(host string, port int) string {
	if host == "0.0.0.0" {
		host = "127.0.0.1"
	}
	return "http://" + net.JoinHostPort(host, strconv.Itoa(port)) + "/"
}

func announce(stdout io.Writer, host string, port int) {
	fmt.Fprintln(stdout, servingURL(host, port))
	if host == "0.0.0.0" {
		fmt.Fprintf(stdout, "LAN access: http://<this-machine-LAN-IP>:%d/\n", port)
	}
}

func runStandalone(o Options, cwd string, stdout, stderr io.Writer) int {
	ctx, stop := processContext()
	defer stop()
	s, err := prepareServing(o, cwd, nil, stderr)
	if err != nil {
		fmt.Fprintln(stderr, err)
		return 1
	}
	defer s.close()
	if err := s.activate(); err != nil {
		fmt.Fprintln(stderr, err)
		return 1
	}
	announce(stdout, s.app.Host, s.app.Port)
	for {
		select {
		case <-ctx.Done():
			return 0
		case err := <-s.serveDone:
			if !errors.Is(err, http.ErrServerClosed) {
				fmt.Fprintln(stderr, err)
				return 1
			}
			return 0
		case err, ok := <-s.watchErrors:
			s.reportWatchError(err, ok)
		}
	}
}
