package gitdiff

import (
	"bytes"
	"context"
	"fmt"
	"path/filepath"
	"strings"
)

// NestedWorktrees returns paths relative to the browsing root, which can itself
// be a linked worktree or a subdirectory. Never follow paths from Git outside it.
func NestedWorktrees(ctx context.Context, root string) ([]string, error) {
	data, err := run(ctx, root, "worktree", "list", "--porcelain", "-z")
	if err != nil {
		return nil, err
	}
	var paths []string
	for record := range bytes.SplitSeq(data, []byte{0, 0}) {
		if len(record) == 0 {
			continue
		}
		first, rest, _ := bytes.Cut(record, []byte{0})
		name, ok := strings.CutPrefix(string(first), "worktree ")
		if !ok || !filepath.IsAbs(name) {
			return nil, fmt.Errorf("malformed Git worktree list")
		}
		rel, err := filepath.Rel(root, name)
		if err != nil || !filepath.IsLocal(rel) || rel == "." {
			continue
		}
		stale := false
		for field := range bytes.SplitSeq(rest, []byte{0}) {
			key, _, _ := bytes.Cut(field, []byte(" "))
			if string(key) == "bare" || string(key) == "prunable" {
				stale = true
				break
			}
		}
		if !stale {
			paths = append(paths, filepath.ToSlash(rel))
		}
	}
	return paths, nil
}
