package server

import (
	"encoding/json"
	"net/http"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"testing"

	"github.com/markport/markport/internal/files"
)

func searchStream(t *testing.T, app *Server, query string) ([]files.ContentMatch, searchEvent) {
	t.Helper()
	w := request(app, "localhost:3000", "/api/content-search?stream=1&"+query)
	if w.Code != http.StatusOK || !w.Flushed || !strings.HasPrefix(w.Header().Get("Content-Type"), "application/x-ndjson") {
		t.Fatalf("search stream: %d %s", w.Code, w.Body)
	}
	var matches []files.ContentMatch
	var last searchEvent
	for i, line := range strings.Split(strings.TrimSpace(w.Body.String()), "\n") {
		var event searchEvent
		if err := json.Unmarshal([]byte(line), &event); err != nil {
			t.Fatal(err)
		}
		if i == 0 && event.Type != "progress" || event.FilesScanned < last.FilesScanned || event.BytesRead < last.BytesRead {
			t.Fatalf("unexpected progress: %+v", event)
		}
		if (len(event.Matches) > 0) != (event.Type == "matches") || last.Type == "done" || last.Type == "paused" {
			t.Fatalf("unexpected stream event: %+v", event)
		}
		matches = append(matches, event.Matches...)
		last = event
	}
	if last.Type != "done" && last.Type != "paused" || (last.Type == "paused") != (last.Cursor != "") {
		t.Fatalf("unexpected end: %+v", last)
	}
	return matches, last
}

func TestStreamSearchContinue(t *testing.T) {
	app, dir := newTestServer(t)
	if err := os.Mkdir(filepath.Join(dir, "docs"), 0755); err != nil {
		t.Fatal(err)
	}
	for name, count := range map[string]int{"docs/a.md": 150, "docs/b.md": 100, "docs/skip.md": 10, "outside.md": 10} {
		if err := os.WriteFile(filepath.Join(dir, name), []byte(strings.Repeat("猫 needle\n", count)), 0600); err != nil {
			t.Fatal(err)
		}
	}
	const query = "q=NEEDLE&folder=docs&word=1&include=*.md&exclude=skip.md"
	var all []files.ContentMatch
	params := query
	for i, want := range []int{100, 100, 50} {
		page, end := searchStream(t, app, params)
		if len(page) != want || (end.Type == "done") != (i == 2) {
			t.Fatalf("page %d: %d matches, %+v", i, len(page), end)
		}
		all = append(all, page...)
		params = query + "&cursor=" + end.Cursor
		if i == 0 {
			for _, bad := range []string{params + "&case=1", params + "bad", "q=other&cursor=" + end.Cursor} {
				if r := request(app, "localhost:3000", "/api/content-search?stream=1&"+bad); r.Code != 400 || !strings.Contains(r.Body.String(), "invalid_cursor") {
					t.Fatal(r.Body)
				}
			}
		}
		if i == 2 && (end.FilesScanned != 2 || end.BytesRead != int64(250*len("猫 needle\n"))) {
			t.Fatalf("recounted resumed file: %+v", end)
		}
	}
	for i, m := range all {
		path, line := "docs/a.md", i+1
		if i >= 150 {
			path, line = "docs/b.md", i-149
		}
		if m.Path != path || m.Line != line || m.MatchStart != 2 || line > 1 && m.Before != "猫 needle" {
			t.Fatalf("match %d: %+v", i, m)
		}
	}
	if app.searchPaths != nil {
		t.Fatal("populated filename index during scoped search")
	}
}

func TestStreamSearchIgnored(t *testing.T) {
	if _, err := exec.LookPath("git"); err != nil {
		t.Skip("Git unavailable")
	}
	app, dir := newTestServer(t)
	gitCommand(t, dir, "init", "-q")
	for name, content := range map[string]string{
		".gitignore": "a.txt\n", "a.txt": strings.Repeat("needle\n", 105), "z.txt": strings.Repeat("needle\n", 100),
	} {
		if err := os.WriteFile(filepath.Join(dir, name), []byte(content), 0600); err != nil {
			t.Fatal(err)
		}
	}
	matches, end := searchStream(t, app, "q=needle")
	if end.IgnoredSkipped != 1 || len(matches) != 100 || matches[0].Path != "z.txt" {
		t.Fatal(end)
	}
	matches, end = searchStream(t, app, "q=needle&cursor="+end.Cursor)
	if end.Type != "done" || len(matches) != 0 || end.IgnoredSkipped != 1 {
		t.Fatal(end)
	}
	const q = "q=needle&ignored=1"
	matches, end = searchStream(t, app, q)
	if len(matches) != 100 || matches[0].Path != "z.txt" {
		t.Fatal(end)
	}
	matches, end = searchStream(t, app, q+"&cursor="+end.Cursor)
	if len(matches) != 100 || matches[0].Path != "a.txt" || matches[0].Line != 1 {
		t.Fatal(end)
	}
	matches, end = searchStream(t, app, q+"&cursor="+end.Cursor)
	if len(matches) != 5 || matches[0].Line != 101 || end.Type != "done" || end.IgnoredSkipped != 0 {
		t.Fatal(end)
	}
}

func TestStreamSearchValidation(t *testing.T) {
	app, _ := newTestServer(t)
	for query, want := range map[string]int{"q=x&folder=..": 400, "q=x&folder=missing": 404, "q=%5B&regex=1": 400, "q=x&include=%5B": 400, "q=x&cursor=foo": 400} {
		if r := request(app, "localhost:3000", "/api/content-search?stream=1&"+query); r.Code != want || r.Flushed {
			t.Errorf("%s: %d %s", query, r.Code, r.Body)
		}
	}
}

func TestStreamSearchSubmoduleInBatch(t *testing.T) {
	if _, err := exec.LookPath("git"); err != nil {
		t.Skip("Git unavailable")
	}
	app, dir := newTestServer(t)
	gitCommand(t, dir, "init", "-q")
	if err := os.Mkdir(filepath.Join(dir, "module"), 0755); err != nil {
		t.Fatal(err)
	}
	for name, content := range map[string]string{
		".gitignore": "*.txt\n", "hidden.txt": "needle", "tracked.txt": "needle", "module/data.md": "needle",
	} {
		if err := os.WriteFile(filepath.Join(dir, name), []byte(content), 0600); err != nil {
			t.Fatal(err)
		}
	}
	gitCommand(t, dir, "add", "-f", "tracked.txt")
	gitCommand(t, dir, "update-index", "--add", "--cacheinfo", "160000,"+strings.Repeat("1", 40)+",module")
	matches, end := searchStream(t, app, "q=needle")
	if end.IgnoredSkipped != 1 || len(matches) != 2 || matches[0].Path != "module/data.md" || matches[1].Path != "tracked.txt" {
		t.Fatalf("matches %+v, end %+v", matches, end)
	}
}
