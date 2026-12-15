package files

import (
	"context"
	"fmt"
	"os"
	"path/filepath"
	"reflect"
	"runtime"
	"strings"
	"testing"
)

func TestSearchContentLineBoundariesAndUnicode(t *testing.T) {
	for _, test := range []struct {
		name, content, query string
		want                 []ContentMatch
	}{
		{"first", "NEEDLE\nfollowing\n", "needle", []ContentMatch{{Path: "file.txt", Line: 1, Text: "NEEDLE", After: "following", MatchStart: 0, MatchEnd: 6}}},
		{"last", "before\nNeEdLe", "NEEDLE", []ContentMatch{{Path: "file.txt", Line: 2, Text: "NeEdLe", Before: "before", MatchStart: 0, MatchEnd: 6}}},
		{"single", "needle", "needle", []ContentMatch{{Path: "file.txt", Line: 1, Text: "needle", MatchStart: 0, MatchEnd: 6}}},
		{"unicode-context", "İ filler\nNEEDLE\nİ context", "needle", []ContentMatch{{Path: "file.txt", Line: 2, Text: "NEEDLE", Before: "İ filler", After: "İ context", MatchStart: 0, MatchEnd: 6}}},
		{"crlf", "before\r\nNeedle\r\nafter\r\n", "needle", []ContentMatch{{Path: "file.txt", Line: 2, Text: "Needle", Before: "before", After: "after", MatchStart: 0, MatchEnd: 6}}},
		{"folded-offset", "İ start NEEDLE\n", "needle", []ContentMatch{{Path: "file.txt", Line: 1, Text: "İ start NEEDLE"}}},
		{"folded-query", "İ\n", "i", []ContentMatch{{Path: "file.txt", Line: 1, Text: "İ"}}},
		{"full-context", "İ" + strings.Repeat("x", 120) + "NEEDLE" + strings.Repeat("y", 20), "needle", []ContentMatch{{Path: "file.txt", Line: 1, Text: "İ" + strings.Repeat("x", 120) + "NEEDLE" + strings.Repeat("y", 20)}}},
		{"multiline", "before\nneedle\nafter", "before\nneedle", []ContentMatch{}},
		{"absent", "there is no matching text\n", "needle", []ContentMatch{}},
	} {
		t.Run(test.name, func(t *testing.T) {
			dir := t.TempDir()
			if err := os.WriteFile(filepath.Join(dir, "file.txt"), []byte(test.content), 0600); err != nil {
				t.Fatal(err)
			}
			store, err := New(dir)
			if err != nil {
				t.Fatal(err)
			}
			defer store.Close()
			result, err := store.SearchContent(context.Background(), "", test.query)
			if err != nil || result.Limit != "" || !reflect.DeepEqual(result.Matches, test.want) || result.FilesScanned != 1 || result.BytesRead != int64(len(test.content)) {
				t.Fatalf("got %+v err=%v want=%+v", result, err, test.want)
			}
		})
	}
}

func TestSearchContentEntryLimit(t *testing.T) {
	dir := t.TempDir()
	// Image entries consume the entry budget without consuming file budget.
	for i := 0; i < MaxSearchEntries+1; i++ {
		if err := os.WriteFile(filepath.Join(dir, fmt.Sprintf("image-%05d.png", i)), nil, 0600); err != nil {
			t.Fatal(err)
		}
	}
	store, err := New(dir)
	if err != nil {
		t.Fatal(err)
	}
	defer store.Close()
	result, err := store.SearchContent(context.Background(), "", "absent")
	if err != nil || result.Limit != "entries" || result.FilesScanned != 0 || len(result.Matches) != 0 {
		t.Fatalf("entry limit: %+v %v", result, err)
	}
	if err := os.WriteFile(filepath.Join(dir, "zz-target.txt"), []byte("needle"), 0600); err != nil {
		t.Fatal(err)
	}
	searchAll(t, store)
}

func searchAll(t *testing.T, store *Store) ContentSearch {
	t.Helper()
	var last ContentSearch
	check := func(_ context.Context, names []string) ([]string, error) {
		if len(names) > 2048 {
			t.Fatalf("oversized ignore batch: %d", len(names))
		}
		return nil, nil
	}
	next, err := store.SearchPage(t.Context(), SearchOptions{Query: "needle"}, false, SearchCursor{}, check, func(result ContentSearch) error {
		last = result
		return nil
	})
	if err != nil || next.Path != "" || len(last.Matches) != 1 || last.Matches[0].Path != "zz-target.txt" {
		t.Fatalf("streaming search: %+v, %+v, %v", last, next, err)
	}
	return last
}

func TestSearchPageScopeCancellationAndOrder(t *testing.T) {
	dir := t.TempDir()
	for _, name := range []string{"docs/z", "docs/a/b", "docs/a.b", "docs/.git/skip", "docs/node_modules/skip", "docs/.venv/skip", "docs2/outside"} {
		if err := os.MkdirAll(filepath.Dir(filepath.Join(dir, name)), 0755); err != nil {
			t.Fatal(err)
		}
		if err := os.WriteFile(filepath.Join(dir, name), []byte("needle"), 0600); err != nil {
			t.Fatal(err)
		}
	}
	if runtime.GOOS != "windows" {
		if err := os.Symlink(filepath.Join(dir, "docs2"), filepath.Join(dir, "docs", "link")); err != nil {
			t.Fatal(err)
		}
	}
	store, err := New(dir)
	if err != nil {
		t.Fatal(err)
	}
	defer store.Close()
	ctx, cancel := context.WithCancel(t.Context())
	defer cancel()
	var reports int
	check := func(_ context.Context, names []string) ([]string, error) {
		if !reflect.DeepEqual(names, []string{"docs/a.b", "docs/a/b", "docs/z"}) {
			t.Fatalf("paths: %v", names)
		}
		return nil, nil
	}
	_, err = store.SearchPage(ctx, SearchOptions{Query: "needle", Folder: "docs"}, false, SearchCursor{}, check, func(result ContentSearch) error {
		reports++
		if result.FilesScanned == 1 {
			cancel()
		}
		return nil
	})
	if err != context.Canceled || reports != 2 {
		t.Fatalf("cancellation: %v, reports %d", err, reports)
	}
}
