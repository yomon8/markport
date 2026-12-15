package server

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"net/url"
	"os"
	"os/exec"
	"path/filepath"
	"slices"
	"strings"
	"testing"
	"time"

	"github.com/markport/markport/internal/files"
)

func worktreeRepo(t *testing.T) string {
	t.Helper()
	if _, err := exec.LookPath("git"); err != nil {
		t.Skip("Git unavailable")
	}
	dir := t.TempDir()
	gitCommand(t, dir, "init", "-q")
	gitCommand(t, dir, "config", "user.email", "test@example.com")
	gitCommand(t, dir, "config", "user.name", "Test")
	if err := os.WriteFile(filepath.Join(dir, "README.md"), []byte("# Visible\n"), 0644); err != nil {
		t.Fatal(err)
	}
	gitCommand(t, dir, "add", ".")
	gitCommand(t, dir, "commit", "-qm", "initial")
	return dir
}

func TestNestedWorktrees(t *testing.T) {
	dir := worktreeRepo(t)
	const nested = ".worktrees/機能 A"
	gitCommand(t, dir, "worktree", "add", "-q", "--detach", nested, "HEAD")
	gitCommand(t, dir, "worktree", "add", "-q", "-b", "feature/other", ".worktrees/other", "HEAD")
	gitCommand(t, dir, "worktree", "lock", ".worktrees/other")
	if err := os.WriteFile(filepath.Join(dir, nested, "private.md"), []byte("private-needle\n"), 0644); err != nil {
		t.Fatal(err)
	}
	gitCommand(t, dir, "init", "-q", "independent")
	for _, folder := range []string{"empty", ".worktrees-backup"} {
		if err := os.Mkdir(filepath.Join(dir, folder), 0755); err != nil {
			t.Fatal(err)
		}
	}
	app := gitServer(t, dir)
	const host = "localhost:3000"
	// The first direct request must be filtered even before loading the tree.
	for _, endpoint := range []string{
		"/api/file?path=" + url.QueryEscape(nested+"/private.md"),
		"/api/download?path=.worktrees/other/README.md",
		"/api/asset?path=.worktrees/other/image.png",
		"/api/pdf?path=.worktrees/other/file.pdf",
		"/api/preview/.worktrees/other/index.html",
		"/api/interactive/" + app.InstanceID() + "/.worktrees/other/index.html",
		"/api/tree?path=.worktrees/other",
		"/api/content-search?folder=.worktrees/other&q=Visible",
		"/api/git/file-history?path=.worktrees/other/README.md",
		"/api/git/file-at?path=.worktrees/other/README.md",
		"/api/git/diff?path=.worktrees/other/README.md",
	} {
		if r := request(app, host, endpoint); r.Code != 400 || !strings.Contains(r.Body.String(), "invalid_path") {
			t.Errorf("%s: %d %s", endpoint, r.Code, r.Body)
		}
	}
	tree := request(app, host, "/api/tree")
	var page files.Page
	if err := json.Unmarshal(tree.Body.Bytes(), &page); err != nil {
		t.Fatal(err)
	}
	if len(page.Entries) != 4 || strings.Contains(tree.Body.String(), `"name":".worktrees"`) {
		t.Fatalf("tree %s", tree.Body)
	}
	for _, endpoint := range []string{"/api/search-index", "/api/content-search?q=private-needle&ignored=1", "/api/content-search?q=private-needle&ignored=1&stream=1", "/api/git/changes"} {
		r := request(app, host, endpoint)
		if r.Code != 200 || strings.Contains(r.Body.String(), ".worktrees/") || strings.Contains(r.Body.String(), "private-needle") {
			t.Errorf("%s: %d %s", endpoint, r.Code, r.Body)
		}
	}
	// The root directory's mtime stays the same when the container changes.
	notes := filepath.Join(dir, ".worktrees", "notes.md")
	if err := os.WriteFile(notes, []byte("notes"), 0644); err != nil {
		t.Fatal(err)
	}
	req := httptest.NewRequest(http.MethodGet, "/api/tree", nil)
	req.Host = host
	req.Header.Set("If-None-Match", tree.Header().Get("ETag"))
	w := httptest.NewRecorder()
	app.ServeHTTP(w, req)
	if w.Code != 200 || !strings.Contains(w.Body.String(), `"name":".worktrees"`) {
		t.Fatalf("mixed parent %d %s", w.Code, w.Body)
	}
	r := request(app, host, "/api/tree?path=.worktrees")
	if err := json.Unmarshal(r.Body.Bytes(), &page); err != nil || len(page.Entries) != 1 || page.Entries[0].Name != "notes.md" {
		t.Fatalf("mixed listing %s", r.Body)
	}
	sub := gitServer(t, filepath.Join(dir, ".worktrees"))
	if r := request(sub, host, "/api/search-index"); r.Code != 200 || !strings.Contains(r.Body.String(), "notes.md") || strings.Contains(r.Body.String(), "README.md") {
		t.Fatalf("subfolder %s", r.Body)
	}
	linked := gitServer(t, filepath.Join(dir, nested))
	if r := request(linked, host, "/api/file?path=private.md"); r.Code != 200 || !strings.Contains(r.Body.String(), "private-needle") {
		t.Fatalf("linked checkout %s", r.Body)
	}
}

func TestWorktreeChangesAndHistory(t *testing.T) {
	dir := worktreeRepo(t)
	app := gitServer(t, dir)
	const host = "localhost:3000"
	const name = "reviews/topic"
	folder := filepath.Join(dir, name)
	write := func() {
		t.Helper()
		if err := os.MkdirAll(folder, 0755); err != nil {
			t.Fatal(err)
		}
		if err := os.WriteFile(filepath.Join(folder, "normal.md"), []byte("ordinary file"), 0644); err != nil {
			t.Fatal(err)
		}
	}
	write()
	gitCommand(t, dir, "add", name)
	gitCommand(t, dir, "commit", "-qm", "old folder")
	gitCommand(t, dir, "rm", "-qr", name)
	gitCommand(t, dir, "commit", "-qm", "remove folder")
	index := func(want string, absent string) {
		t.Helper()
		r := request(app, host, "/api/search-index")
		if r.Code != 200 || !strings.Contains(r.Body.String(), want) || strings.Contains(r.Body.String(), absent) {
			t.Fatalf("index %s", r.Body)
		}
	}
	index("README.md", "reviews/")
	gitCommand(t, dir, "worktree", "add", "-q", "--detach", name, "HEAD")
	index("README.md", "reviews/")
	r := request(app, host, "/api/git/history")
	if r.Code != 200 || !strings.Contains(r.Body.String(), "initial") || strings.Contains(r.Body.String(), "folder") {
		t.Fatalf("history %s", r.Body)
	}
	gitCommand(t, dir, "worktree", "move", name, "moved")
	write()
	index("reviews/topic/normal.md", "moved/")
	r = request(app, host, "/api/git/history")
	if !strings.Contains(r.Body.String(), "old folder") {
		t.Fatalf("history after move %s", r.Body)
	}
	gitCommand(t, dir, "worktree", "remove", "moved")
	folder = filepath.Join(dir, "moved")
	write()
	index("moved/normal.md", "moved/README.md")
	gitCommand(t, dir, "worktree", "add", "-q", "--detach", "stale", "HEAD")
	index("moved/normal.md", "stale/")
	if err := os.RemoveAll(filepath.Join(dir, "stale")); err != nil {
		t.Fatal(err)
	}
	folder = filepath.Join(dir, "stale")
	write()
	index("stale/normal.md", "stale/README.md")
}

func TestWorktreeDiscoveryKeepsUnrelatedCheckouts(t *testing.T) {
	dir := worktreeRepo(t)
	other := worktreeRepo(t)
	// Both checkouts have a .git file, but only one belongs to the served repo.
	gitCommand(t, other, "worktree", "add", "-q", "--detach", filepath.Join(dir, "foreign"), "HEAD")
	gitCommand(t, dir, "worktree", "add", "-q", "--detach", "local", "HEAD")
	app := gitServer(t, dir)
	r := request(app, "localhost:3000", "/api/search-index")
	if r.Code != 200 || !strings.Contains(r.Body.String(), "foreign/README.md") || strings.Contains(r.Body.String(), "local/README.md") {
		t.Fatalf("index %s", r.Body)
	}
	if r := request(app, "localhost:3000", "/api/file?path=foreign/README.md"); r.Code != 200 {
		t.Fatalf("foreign checkout %d %s", r.Code, r.Body)
	}
	// Simulate a failed rediscovery after an exclusion has been established.
	ctx, cancel := context.WithCancel(t.Context())
	cancel()
	if app.refreshWorktrees(ctx) || !app.Files.InWorktree("local/README.md") {
		t.Fatal("canceled lookup discarded the last known exclusion")
	}
}

func TestWatchReconcilesNestedWorktree(t *testing.T) {
	dir := worktreeRepo(t)
	app := gitServer(t, dir)
	requireWatch(t, app)
	events, unsubscribe := app.subscribeEvents()
	defer unsubscribe()
	waitFor := func(pred func(files.ChangeBatch) bool) {
		t.Helper()
		deadline := time.After(5 * time.Second)
		for {
			select {
			case batch, ok := <-events:
				if !ok {
					t.Fatal("watch stopped")
				}
				if pred(batch) {
					return
				}
			case <-deadline:
				t.Fatal("timed out waiting for worktree update")
			}
		}
	}
	gitCommand(t, dir, "worktree", "add", "-q", "--detach", "review", "HEAD")
	waitFor(func(batch files.ChangeBatch) bool {
		for _, name := range batch.Paths {
			if name == "review" || strings.HasPrefix(name, "review/") {
				t.Errorf("worktree in watch event: %s", name)
			}
		}
		return app.Files.InWorktree("review")
	})
	gitCommand(t, dir, "worktree", "remove", "review")
	waitFor(func(files.ChangeBatch) bool { return !app.Files.InWorktree("review") })
	if err := os.Mkdir(filepath.Join(dir, "review"), 0755); err != nil {
		t.Fatal(err)
	}
	waitFor(func(batch files.ChangeBatch) bool { return slices.Contains(batch.Paths, "review") })
	if err := os.WriteFile(filepath.Join(dir, "review", "normal.md"), []byte("visible"), 0644); err != nil {
		t.Fatal(err)
	}
	waitFor(func(batch files.ChangeBatch) bool { return slices.Contains(batch.Paths, "review/normal.md") })
}
