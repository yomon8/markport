package cli

import (
	"bufio"
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"net"
	"net/http"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"strings"
	"testing"
	"time"

	"github.com/markport/markport/internal/discovery"
	"github.com/markport/markport/internal/restart"
)

func TestLauncherRejectsConcurrentAndStaleRestartRequests(t *testing.T) {
	instance := restart.RandomID(16)
	l := &launcher{active: &workerProcess{state: workerReply{ID: instance, Version: "v1.2.3"}}, busy: true}
	request := restart.Request{Action: "start", Target: instance, Version: "v1.2.4", Operation: restart.RandomID(16)}
	if reply := l.handleTarget(context.Background(), request); reply.State != "failed" || !strings.Contains(reply.Message, "already restarting") {
		t.Fatalf("second restart was not rejected: %+v", reply)
	}
	l.busy = false
	request.Target = restart.RandomID(16)
	if reply := l.handleTarget(context.Background(), request); reply.State != "failed" || !strings.Contains(reply.Message, "server changed") {
		t.Fatalf("stale instance was not rejected: %+v", reply)
	}
	request.Target, request.Version = instance, "v1.2.2"
	if reply := l.handleTarget(context.Background(), request); reply.State != "failed" || !strings.Contains(reply.Message, "must be newer") {
		t.Fatalf("older version was not rejected: %+v", reply)
	}
}

func TestLauncherRejectsUnsafeStops(t *testing.T) {
	id := restart.RandomID(16)
	l := &launcher{active: &workerProcess{state: workerReply{ID: id, Version: "v1.2.3"}}}
	l.config.Control.ManagerID = restart.RandomID(16)
	request := restart.Request{Action: "stop", Target: id}
	if reply := l.relay(t.Context(), request); reply.State != "failed" {
		t.Fatalf("manager stopped itself: %+v", reply)
	}
	l.busy = true
	if reply := l.handleTarget(t.Context(), request); reply.State != "failed" {
		t.Fatalf("stop during restart: %+v", reply)
	}
	l.busy = false
	request.Target = restart.RandomID(16)
	if reply := l.handleTarget(t.Context(), request); reply.State != "failed" {
		t.Fatalf("stop accepted a stale instance: %+v", reply)
	}
}

func TestStopDevLauncher(t *testing.T) {
	dir := t.TempDir()
	path := filepath.Join(dir, "markport")
	if runtime.GOOS == "windows" {
		path += ".exe"
	}
	buildRestartTestBinary(t, path, "dev")
	cache := t.TempDir()
	for _, key := range []string{"XDG_CACHE_HOME", "HOME", "LOCALAPPDATA"} {
		t.Setenv(key, cache)
	}
	registry, err := discovery.Default()
	if err != nil {
		t.Fatal(err)
	}
	ctx, cancel := context.WithTimeout(t.Context(), 20*time.Second)
	defer cancel()
	cmd := exec.CommandContext(ctx, path, "--no-config", "--auto-port", t.TempDir())
	stdout, err := cmd.StdoutPipe()
	if err != nil {
		t.Fatal(err)
	}
	cmd.Stderr = os.Stderr
	if err := cmd.Start(); err != nil {
		t.Fatal(err)
	}
	defer func() {
		if cmd.ProcessState == nil {
			_ = cmd.Process.Kill()
			_ = cmd.Wait()
		}
	}()
	if _, err := bufio.NewReader(stdout).ReadString('\n'); err != nil {
		t.Fatal(err)
	}
	instances, err := registry.Discover(ctx)
	if err != nil || len(instances) != 1 || instances[0].StopID == "" || instances[0].RestartID != "" {
		t.Fatalf("unexpected dev capabilities: %+v, %v", instances, err)
	}
	target := instances[0]
	manager := &launcher{ctx: ctx, registry: registry, active: &workerProcess{state: workerReply{ID: restart.RandomID(16)}}}
	manager.config.Control.ManagerID = restart.RandomID(16)
	reply := manager.relay(ctx, restart.Request{Action: "stop", Target: target.StopID})
	if reply.State != "stopped" {
		t.Fatalf("stop failed: %+v", reply)
	}
	if err := cmd.Wait(); err != nil {
		t.Fatal(err)
	}
	if _, err := os.Stat(filepath.Join(registry.Directory, target.StopID+".json")); !os.IsNotExist(err) {
		t.Fatalf("registration not removed: %v", err)
	}
	listener, err := net.Listen("tcp", fmt.Sprintf("127.0.0.1:%d", target.Port))
	if err != nil {
		t.Fatal(err)
	}
	listener.Close()
}

func TestLauncherReplacesWorkerAndRecoversFromActivationFailure(t *testing.T) {
	dir := t.TempDir()
	cwd := t.TempDir()
	root := filepath.Join(cwd, "notes")
	if err := os.Mkdir(root, 0700); err != nil {
		t.Fatal(err)
	}
	root, err := filepath.EvalSymlinks(root)
	if err != nil {
		t.Fatal(err)
	}
	cwd = filepath.Dir(root)
	suffix := ""
	if runtime.GOOS == "windows" {
		suffix = ".exe"
	}
	path, newer := filepath.Join(dir, "markport"+suffix), filepath.Join(dir, "newer"+suffix)
	buildRestartTestBinary(t, path, "v1.2.3")
	buildRestartTestBinary(t, newer, "v1.2.4")

	cache := t.TempDir()
	cmd := exec.Command(path, "notes", "--auto-port", "--title", "Restart fixture", "--manage-servers")
	cmd.Dir = cwd
	cmd.Env = append(os.Environ(), "XDG_CACHE_HOME="+cache, "HOME="+cache, "LOCALAPPDATA="+cache)
	stdout, err := cmd.StdoutPipe()
	if err != nil {
		t.Fatal(err)
	}
	cmd.Stderr = os.Stderr
	if err := cmd.Start(); err != nil {
		t.Fatal(err)
	}
	stopped := false
	t.Cleanup(func() {
		if !stopped {
			_ = cmd.Process.Kill()
			_ = cmd.Wait()
		}
	})
	lines := make(chan string, 2)
	go func() {
		defer close(lines)
		scanner := bufio.NewScanner(stdout)
		for scanner.Scan() {
			lines <- scanner.Text()
		}
	}()
	timer := time.NewTimer(12 * time.Second)
	defer timer.Stop()
	readLine := func() string {
		t.Helper()
		select {
		case line, ok := <-lines:
			if !ok {
				t.Fatal("launcher exited before announcing its URLs")
			}
			return line
		case <-timer.C:
			t.Fatal("launcher did not announce its URLs")
			return ""
		}
	}
	address := strings.TrimSuffix(readLine(), "/")

	client := &http.Client{Timeout: 2 * time.Second}
	info := func() struct {
		WorkingDirectory string
		Management       struct{ ID, Access string }
		Instances        []discovery.Instance
	} {
		t.Helper()
		var result struct {
			WorkingDirectory string
			Management       struct{ ID, Access string }
			Instances        []discovery.Instance
		}
		readRestartTestJSON(t, client, address+"/api/info", &result)
		if len(result.Instances) != 1 || !restart.ValidID(result.Management.ID) || result.Management.Access != "local" || result.WorkingDirectory != cwd ||
			result.Instances[0].RootPath != root || result.Instances[0].URL != address+"/" {
			t.Fatalf("server settings changed: %+v", result)
		}
		return result
	}
	current := info().Instances[0]
	if current.Version != "v1.2.3" || current.RestartID == "" || current.PID == cmd.Process.Pid {
		t.Fatalf("unexpected initial worker: %+v", current)
	}
	check := func(id string) restart.Reply {
		t.Helper()
		reply, err := browserRestartTestCall(client, address, "", restart.Request{Action: "check", Target: id})
		if err != nil {
			t.Fatal(err)
		}
		return reply
	}
	switchTo := func(id, version string) restart.Reply {
		t.Helper()
		operation := restart.RandomID(16)
		start, err := browserRestartTestCall(client, address, "", restart.Request{
			Action: "start", Target: id, Version: version, Operation: operation,
		})
		if err == nil && start.State != "pending" {
			t.Fatalf("restart did not start: %+v", start)
		}
		deadline := time.Now().Add(20 * time.Second)
		for time.Now().Before(deadline) {
			result, err := browserRestartTestCall(client, address, "", restart.Request{Action: "status", Operation: operation})
			if err == nil && (result.State == "succeeded" || result.State == "failed") {
				return result
			}
			time.Sleep(50 * time.Millisecond)
		}
		t.Fatal("restart did not complete")
		return restart.Reply{}
	}
	install := func(replacement, backup string) {
		t.Helper()
		if err := os.Rename(path, filepath.Join(dir, backup+suffix)); err != nil {
			t.Fatal(err)
		}
		if err := os.Rename(replacement, path); err != nil {
			t.Fatal(err)
		}
	}
	if reply := check(current.RestartID); reply.State != "unavailable" {
		t.Fatalf("same version offered: %+v", reply)
	}
	install(newer, "previous")
	if reply := check(current.RestartID); reply.State != "available" || reply.Installed != "v1.2.4" {
		t.Fatalf("newer version not offered: %+v", reply)
	}
	if reply := switchTo(current.RestartID, "v1.2.4"); reply.State != "succeeded" {
		t.Fatalf("restart failed: %+v", reply)
	}
	replaced := info().Instances[0]
	if replaced.Version != "v1.2.4" || replaced.PID == current.PID || replaced.RestartID == current.RestartID {
		t.Fatalf("unexpected replacement worker: %+v", replaced)
	}
	if reply := check(current.RestartID); reply.State != "failed" {
		t.Fatalf("stale instance was accepted: %+v", reply)
	}
	var config struct{ Title string }
	readRestartTestJSON(t, client, address+"/api/config", &config)
	if config.Title != "Restart fixture" {
		t.Fatalf("title changed: %q", config.Title)
	}

	failing := filepath.Join(dir, "failing"+suffix)
	source := filepath.Join(dir, "failing.go")
	if err := os.WriteFile(source, []byte(failingActivationWorker), 0600); err != nil {
		t.Fatal(err)
	}
	build := exec.CommandContext(t.Context(), "go", "build", "-o", failing, source)
	if output, err := build.CombinedOutput(); err != nil {
		t.Fatalf("build failing worker: %v\n%s", err, output)
	}
	install(failing, "intermediate")
	if reply := check(replaced.RestartID); reply.State != "available" || reply.Installed != "v1.2.5" {
		t.Fatalf("expected the activation failure fixture: %+v", reply)
	}
	if reply := switchTo(replaced.RestartID, "v1.2.5"); reply.State != "failed" || !strings.Contains(reply.Message, "previous version resumed") {
		t.Fatalf("previous worker was not restored after activation failed: %+v", reply)
	}
	if _, err := os.Stat(filepath.Join(cwd, "port-released")); err != nil {
		t.Fatal("previous worker did not release its port:", err)
	}
	if recovered := info().Instances[0]; recovered.PID != replaced.PID || recovered.RestartID != replaced.RestartID || recovered.Version != replaced.Version {
		t.Fatalf("wrong worker after recovery: %+v", recovered)
	}

	if runtime.GOOS == "windows" {
		// os.Process.Signal(os.Interrupt) is not available on Windows. Killing the
		// launcher instead exercises the worker's pipe-EOF cleanup path.
		err = cmd.Process.Kill()
	} else {
		err = cmd.Process.Signal(os.Interrupt)
	}
	if err != nil {
		t.Fatal(err)
	}
	err = cmd.Wait()
	stopped = true
	if runtime.GOOS != "windows" && err != nil {
		t.Fatal("launcher did not stop cleanly:", err)
	}
	deadline := time.Now().Add(6 * time.Second)
	for time.Now().Before(deadline) {
		response, err := client.Get(address + "/api/instance")
		if err != nil {
			return
		}
		_ = response.Body.Close()
		time.Sleep(50 * time.Millisecond)
	}
	t.Fatal("worker still serves after launcher exit")
}

func buildRestartTestBinary(t *testing.T, path, version string) {
	t.Helper()
	cmd := exec.CommandContext(t.Context(), "go", "build", "-ldflags", "-X github.com/markport/markport/internal/cli.Version="+version, "-o", path, "./cmd/markport")
	cmd.Dir = "../.."
	if output, err := cmd.CombinedOutput(); err != nil {
		t.Fatalf("build Markport %s: %v\n%s", version, err, output)
	}
}

func readRestartTestJSON(t *testing.T, client *http.Client, url string, into any) {
	t.Helper()
	response, err := client.Get(url)
	if err != nil {
		t.Fatal(err)
	}
	defer response.Body.Close()
	if response.StatusCode != 200 {
		t.Fatalf("GET %s returned HTTP %d", url, response.StatusCode)
	}
	if err := json.NewDecoder(response.Body).Decode(into); err != nil {
		t.Fatal(err)
	}
}

func browserRestartTestCall(client *http.Client, address, key string, request restart.Request) (restart.Reply, error) {
	data, err := json.Marshal(request)
	if err != nil {
		return restart.Reply{}, err
	}
	r, err := http.NewRequest(http.MethodPost, address+restart.BrowserPath, bytes.NewReader(data))
	if err != nil {
		return restart.Reply{}, err
	}
	r.Header.Set("Origin", address)
	r.Header.Set("Content-Type", "application/json")
	r.Header.Set("X-Markport-Control", key)
	response, err := client.Do(r)
	if err != nil {
		return restart.Reply{}, err
	}
	defer response.Body.Close()
	if response.StatusCode != 200 && response.StatusCode != 202 {
		return restart.Reply{}, fmt.Errorf("restart request returned HTTP %d", response.StatusCode)
	}
	var reply restart.Reply
	err = json.NewDecoder(response.Body).Decode(&reply)
	return reply, err
}

const failingActivationWorker = `package main

import (
	"encoding/json"
	"fmt"
	"io"
	"net"
	"os"
	"strconv"
	"strings"
)

func main() {
	const version = "v1.2.5"
	if len(os.Args) == 2 && os.Args[1] == "--version" {
		fmt.Println(version)
		return
	}
	var config struct {
		Options struct {
			Directory string
			Host string
			Port int
		}
	}
	input := json.NewDecoder(os.Stdin)
	if input.Decode(&config) != nil {
		return
	}
	output := json.NewEncoder(os.Stdout)
	_ = output.Encode(map[string]any{"Version": version, "Root": config.Options.Directory,
		"Port": config.Options.Port, "ID": strings.Repeat("a", 32)})
	var command struct { Sequence int }
	if input.Decode(&command) != nil {
		return
	}
	listener, err := net.Listen("tcp", net.JoinHostPort(config.Options.Host, strconv.Itoa(config.Options.Port)))
	if err == nil {
		_ = listener.Close()
		_ = os.WriteFile("port-released", nil, 0600)
	}
	_ = output.Encode(map[string]any{"Sequence": command.Sequence, "Error": "injected activation failure"})
	_, _ = io.Copy(io.Discard, os.Stdin)
}
`
