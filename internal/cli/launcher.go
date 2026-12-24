package cli

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/netip"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"time"

	"github.com/markport/markport/internal/discovery"
	"github.com/markport/markport/internal/restart"
	"github.com/markport/markport/internal/server"
	"github.com/markport/markport/internal/update"
)

const (
	workerStartupTimeout = 10 * time.Second
	resultLifetime       = 5 * time.Minute
	maxRestartResults    = 128
)

type launcher struct {
	ctx      context.Context
	cancel   context.CancelFunc
	path     string
	config   workerConfig
	registry *discovery.Registry
	stderr   io.Writer
	exited   chan *workerProcess

	mu      sync.Mutex
	active  *workerProcess
	busy    bool
	closing bool
	jobs    sync.WaitGroup
	results map[string]restartResult
	routes  map[string]restartRoute
}

type restartResult struct {
	reply   restart.Reply
	expires time.Time
}
type restartRoute struct {
	endpoint restart.Endpoint
	request  restart.Request
	expires  time.Time
}

func installationPath() (string, error) {
	path, err := os.Executable()
	if err != nil {
		return "", err
	}
	path, err = filepath.EvalSymlinks(path)
	if err != nil {
		return "", err
	}
	return filepath.Abs(path)
}

func runLauncher(o Options, cwd string, stdout, stderr io.Writer) int {
	path, err := installationPath()
	if err != nil {
		fmt.Fprintf(stderr, "Warning: Markport restart unavailable: %v\n", err)
		return runStandalone(o, cwd, stdout, stderr)
	}
	ctx, cancel := processContext()
	defer cancel()
	l := &launcher{
		ctx: ctx, cancel: cancel, path: path, stderr: stderr, exited: make(chan *workerProcess, 1),
		results: make(map[string]restartResult), routes: make(map[string]restartRoute),
	}
	l.registry, _ = discovery.Default()
	endpoint, closeControl, err := restart.Listen(l.handle)
	if err != nil {
		fmt.Fprintf(stderr, "Warning: Markport restart unavailable: %v\n", err)
		return runStandalone(o, cwd, stdout, stderr)
	}
	defer closeControl()
	config := workerConfig{Options: o, CWD: cwd, Control: server.RestartControl{Endpoint: endpoint, CanStop: true}}
	if o.ManageServers {
		config.Control.ManagerID = restart.RandomID(16)
		config.Control.AccessCode = restart.RandomID(8)
	}
	startup, stopStartup := context.WithTimeout(ctx, workerStartupTimeout)
	worker, err := startWorker(startup, path, config, stderr)
	if err == nil && worker.state.Version != Version {
		err = errors.New("the installation changed during startup; run Markport again")
	}
	if err == nil {
		var active workerReply
		active, err = worker.command(startup, "activate")
		if err == nil {
			err = checkWorkerHTTP(startup, o.Host, active)
			worker.state = active
		}
	}
	stopStartup()
	if err != nil {
		if worker != nil {
			worker.stop()
		}
		if ctx.Err() != nil {
			return 0
		}
		fmt.Fprintln(stderr, err)
		return 1
	}
	// Freeze the first worker's resolved root and actual port, even with --auto-port.
	config.Options.Directory, config.Options.Port, config.Options.AutoPort = worker.state.Root, worker.state.Port, false
	l.mu.Lock()
	l.config, l.active = config, worker
	l.mu.Unlock()
	l.monitor(worker)
	defer func() {
		cancel()
		l.mu.Lock()
		l.closing = true
		l.mu.Unlock()
		l.jobs.Wait()
		l.active.stop()
	}()

	announce(stdout, o.Host, worker.state.Port)
	if addr, _ := netip.ParseAddr(o.Host); o.ManageServers && !addr.IsLoopback() {
		code := config.Control.AccessCode
		fmt.Fprintf(stdout, "Server management code: %s-%s-%s-%s\n", code[:4], code[4:8], code[8:12], code[12:])
	}
	select {
	case <-ctx.Done():
		return 0
	case worker := <-l.exited:
		if worker.waitErr != nil && ctx.Err() == nil {
			fmt.Fprintf(stderr, "Markport worker stopped: %v\n", worker.waitErr)
			return 1
		}
		return 0
	}
}

func (l *launcher) monitor(worker *workerProcess) {
	go func() {
		select {
		case <-l.ctx.Done():
		case <-worker.done:
			l.mu.Lock()
			defer l.mu.Unlock()
			if l.active == worker && !l.closing {
				select {
				case l.exited <- worker:
				default:
				}
			}
		}
	}()
}

func (l *launcher) handle(ctx context.Context, request restart.Request) restart.Reply {
	if strings.HasPrefix(request.Action, "relay-") {
		request.Action = strings.TrimPrefix(request.Action, "relay-")
		return l.relay(ctx, request)
	}
	return l.handleTarget(ctx, request)
}

func (l *launcher) relay(ctx context.Context, request restart.Request) restart.Reply {
	if request.Action == "status" {
		if !restart.ValidID(request.Operation) {
			return restart.Failed("Invalid operation.")
		}
		l.mu.Lock()
		route, ok := l.routes[request.Operation]
		l.mu.Unlock()
		if !ok || time.Now().After(route.expires) {
			return restart.Reply{State: "unknown"}
		}
		if route.endpoint == (restart.Endpoint{}) {
			return l.handleTarget(ctx, request)
		}
		reply, err := route.endpoint.Call(ctx, request)
		if err != nil {
			return restart.Reply{State: "unknown"}
		}
		return reply
	}

	l.mu.Lock()
	active := l.active
	control := l.config.Control
	l.mu.Unlock()
	if active == nil || !restart.ValidID(request.Target) {
		return restart.Failed("The selected server is no longer running. Refresh Server info.")
	}
	var remote restart.Endpoint
	if active.state.ID != request.Target {
		var err error
		if l.registry == nil {
			return restart.Failed("Server discovery is unavailable.")
		}
		remote, err = l.registry.Control(request.Target, request.Action)
		if err != nil {
			return restart.Failed("The selected server changed or does not support this operation. Refresh Server info.")
		}
	}
	switch request.Action {
	case "stop":
		if control.ManagerID == "" || remote == (restart.Endpoint{}) || remote == control.Endpoint {
			return restart.Failed("Only other servers can be stopped.")
		}
	case "check":
	case "start":
		if !restart.ValidID(request.Operation) {
			return restart.Failed("Invalid operation.")
		}
		l.mu.Lock()
		now := time.Now()
		for id, route := range l.routes {
			if now.After(route.expires) {
				delete(l.routes, id)
			}
		}
		if existing, ok := l.routes[request.Operation]; ok && existing.request != request {
			l.mu.Unlock()
			return restart.Failed("This restart request has already been used.")
		}
		if len(l.routes) >= maxRestartResults {
			l.mu.Unlock()
			return restart.Failed("Too many recent restart requests. Try again later.")
		}
		l.routes[request.Operation] = restartRoute{endpoint: remote, request: request, expires: now.Add(resultLifetime)}
		l.mu.Unlock()
	default:
		return restart.Failed("Invalid operation.")
	}

	if remote == (restart.Endpoint{}) {
		return l.handleTarget(ctx, request)
	}
	// Once the browser has confirmed, a closing tab or its own worker handing
	// over the port must not cancel delivery of the confirmed action.
	if request.Action == "start" || request.Action == "stop" {
		ctx = l.ctx
	}
	reply, err := remote.Call(ctx, request)
	if err != nil {
		if request.Action == "start" {
			return restart.Reply{State: "pending"}
		}
		if request.Action == "stop" {
			return restart.Reply{State: "unknown", Message: "Could not verify the stop. Refresh Server info."}
		}
		return restart.Failed("Cannot contact the selected Markport. Refresh Server info.")
	}
	return reply
}

func (l *launcher) handleTarget(ctx context.Context, request restart.Request) restart.Reply {
	l.mu.Lock()
	if request.Action == "status" {
		result, ok := l.results[request.Operation]
		l.mu.Unlock()
		if !ok || time.Now().After(result.expires) {
			return restart.Reply{State: "unknown"}
		}
		return result.reply
	}
	old := l.active
	if l.closing || old == nil || request.Target != old.state.ID {
		l.mu.Unlock()
		return restart.Failed("The selected server changed. Refresh Server info and try again.")
	}
	if request.Action == "stop" {
		if l.busy {
			l.mu.Unlock()
			return restart.Failed("This server is already restarting.")
		}
		// Use the normal launcher shutdown path, including worker cleanup.
		l.closing = true
		l.mu.Unlock()
		l.cancel()
		<-old.done
		if old.waitErr != nil {
			return restart.Failed("The Markport worker exited abnormally. Check the terminal.")
		}
		return restart.Reply{State: "stopped"}
	}
	if !update.StableVersion(old.state.Version) {
		l.mu.Unlock()
		return restart.Reply{State: "unavailable", Current: old.state.Version}
	}
	switch request.Action {
	case "check":
		l.mu.Unlock()
		installed, err := update.InstalledVersion(ctx, l.path)
		if err != nil || !update.StableVersion(installed) {
			return restart.Failed("Cannot verify a stable Markport version at the original installation location.")
		}
		state := "unavailable"
		if update.IsNewerStable(old.state.Version, installed) {
			state = "available"
		}
		return restart.Reply{State: state, Current: old.state.Version, Installed: installed}
	case "start":
		if l.busy {
			l.mu.Unlock()
			return restart.Failed("This server is already restarting.")
		}
		if !restart.ValidID(request.Operation) || !update.IsNewerStable(old.state.Version, request.Version) {
			l.mu.Unlock()
			return restart.Failed("The installed version must be newer than the running version.")
		}
		now := time.Now()
		for id, result := range l.results {
			if now.After(result.expires) {
				delete(l.results, id)
			}
		}
		if existing, ok := l.results[request.Operation]; ok {
			l.mu.Unlock()
			return existing.reply
		}
		if len(l.results) >= maxRestartResults {
			l.mu.Unlock()
			return restart.Failed("Too many recent restart requests. Try again later.")
		}
		l.busy = true
		l.jobs.Add(1)
		pending := restart.Reply{State: "pending"}
		l.results[request.Operation] = restartResult{reply: pending, expires: now.Add(resultLifetime)}
		l.mu.Unlock()
		go func() {
			defer l.jobs.Done()
			result := l.replace(old, request.Version)
			if result.State == "failed" {
				fmt.Fprintf(l.stderr, "Markport restart: %s\n", result.Message)
			}
			l.mu.Lock()
			l.results[request.Operation] = restartResult{reply: result, expires: time.Now().Add(resultLifetime)}
			l.busy = false
			l.mu.Unlock()
		}()
		return pending
	default:
		l.mu.Unlock()
		return restart.Failed("Invalid operation.")
	}
}

func (l *launcher) replace(old *workerProcess, version string) restart.Reply {
	ctx, stop := context.WithTimeout(l.ctx, workerStartupTimeout)
	next, err := startWorker(ctx, l.path, l.config, l.stderr)
	stop()
	if err != nil {
		return restart.Failed("The installed Markport could not prepare for startup. The running server was not stopped.")
	}
	if next.state.Version != version || next.state.Root != old.state.Root || next.state.ID == old.state.ID {
		next.stop()
		return restart.Failed("The installation or browsing directory changed. The running server was not stopped.")
	}
	ctx, stop = context.WithTimeout(l.ctx, workerStartupTimeout)
	_, err = old.command(ctx, "pause")
	stop()
	if err == nil {
		ctx, stop = context.WithTimeout(l.ctx, workerStartupTimeout)
		var reply workerReply
		reply, err = next.command(ctx, "activate")
		if err == nil {
			if reply.ID != next.state.ID || reply.Version != version || reply.Root != next.state.Root || reply.Port != old.state.Port {
				err = errors.New("the replacement did not preserve the original server")
			} else {
				err = checkWorkerHTTP(ctx, l.config.Options.Host, reply)
			}
		}
		stop()
	}
	if err != nil {
		next.stop()
		ctx, stop = context.WithTimeout(l.ctx, workerStartupTimeout)
		resumed, resumeErr := old.command(ctx, "activate")
		if resumeErr == nil {
			resumeErr = checkWorkerHTTP(ctx, l.config.Options.Host, resumed)
		}
		stop()
		if resumeErr != nil {
			return restart.Failed(fmt.Sprintf("The new server could not start and the old server could not resume on its original port: %v", resumeErr))
		}
		return restart.Failed("The new server could not start. The previous version resumed on its original port.")
	}

	l.mu.Lock()
	l.active = next
	l.mu.Unlock()
	l.monitor(next)
	old.stop()
	return restart.Reply{State: "succeeded", Current: old.state.Version, Installed: version}
}

func checkWorkerHTTP(ctx context.Context, host string, worker workerReply) error {
	if !restart.ValidID(worker.ID) || worker.Port < 1 || worker.Port > 65535 {
		return errors.New("invalid worker startup response")
	}
	transport := &http.Transport{}
	defer transport.CloseIdleConnections()
	client := &http.Client{Transport: transport, Timeout: 2 * time.Second, CheckRedirect: func(*http.Request, []*http.Request) error {
		return http.ErrUseLastResponse
	}}
	r, err := http.NewRequestWithContext(ctx, http.MethodGet, servingURL(host, worker.Port)+"api/instance", nil)
	if err != nil {
		return err
	}
	response, err := client.Do(r)
	if err != nil {
		return err
	}
	defer response.Body.Close()
	var info discovery.Info
	if response.StatusCode != http.StatusOK || response.Header.Get("X-Markport-Instance") != worker.ID ||
		json.NewDecoder(io.LimitReader(response.Body, 64*1024)).Decode(&info) != nil || info.Version != worker.Version || info.RootPath != worker.Root {
		return errors.New("the new Markport did not respond with the expected identity")
	}
	return nil
}
