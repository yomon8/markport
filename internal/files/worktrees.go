package files

import (
	"context"
	"io/fs"
	"maps"
	"path"
	"runtime"
	"slices"
	"strings"
)

// A snapshot is immutable after publication. Only ancestors of excluded roots
// need extra work when listing a directory.
type worktreeSet struct {
	roots   map[string]string
	parents map[string]bool
	key     string
}

func pathKey(name string) string {
	if runtime.GOOS == "windows" || runtime.GOOS == "darwin" {
		return strings.ToLower(name)
	}
	return name
}

// SetWorktrees ignores stale registrations, including paths reused by ordinary
// directories. Linked worktrees have a regular .git file, not a .git directory.
func (s *Store) SetWorktrees(paths []string) bool {
	next := &worktreeSet{roots: make(map[string]string), parents: make(map[string]bool)}
	for _, name := range paths {
		if _, err := Parts(name); err != nil {
			continue
		}
		info, err := s.root.Lstat(name + "/.git")
		if err != nil || !info.Mode().IsRegular() {
			continue
		}
		key := pathKey(name)
		next.roots[key] = name
		for dir := path.Dir(key); dir != "."; dir = path.Dir(dir) {
			next.parents[dir] = true
		}
		next.parents[""] = true
	}
	old := s.worktrees.Load()
	if old == nil && len(next.roots) == 0 || old != nil && maps.Equal(old.roots, next.roots) {
		return false
	}
	next.key = strings.Join(slices.Sorted(maps.Keys(next.roots)), "\x00")
	s.worktrees.Store(next)
	return true
}

// WorktreeKey partitions caches whose contents depend on path visibility.
func (s *Store) WorktreeKey() string {
	if set := s.worktrees.Load(); set != nil {
		return set.key
	}
	return ""
}

func (s *Store) InWorktree(name string) bool {
	set := s.worktrees.Load()
	if set == nil || len(set.roots) == 0 {
		return false
	}
	for key := pathKey(name); key != ""; {
		if set.roots[key] != "" {
			return true
		}
		i := strings.LastIndexByte(key, '/')
		if i < 0 {
			break
		}
		key = key[:i]
	}
	return false
}

func (s *Store) HasWorktreeBelow(dir string) bool {
	set := s.worktrees.Load()
	return set != nil && set.parents[pathKey(dir)]
}

func (s *Store) Parts(name string) ([]string, error) {
	parts, err := Parts(name)
	if err == nil && s.InWorktree(name) {
		return nil, ErrPath
	}
	return parts, err
}

// HasGitFileAncestor checks the directories of a validated relative path
// without opening any .git files or walking outside the store.
func (s *Store) HasGitFileAncestor(name string) bool {
	for i, c := range name {
		if c != '/' {
			continue
		}
		if info, err := s.root.Lstat(name[:i] + "/.git"); err == nil && info.Mode().IsRegular() {
			return true
		}
	}
	return false
}

// Hide containers emptied by the filter, but keep unrelated empty directories.
// Only descend along known worktree paths, even in very large repositories.
func (s *Store) hiddenDirectory(ctx context.Context, dir string) bool {
	if s.InWorktree(dir) {
		return true
	}
	if !s.HasWorktreeBelow(dir) {
		return false
	}
	f, err := s.OpenDir(dir)
	if err != nil {
		return false
	}
	entries, err := f.ReadDir(-1)
	_ = f.Close()
	if err != nil {
		return false
	}
	for _, entry := range entries {
		if ctx.Err() != nil {
			return false
		}
		if Excluded(entry.Name()) {
			continue
		}
		child := path.Join(dir, entry.Name())
		info, err := s.root.Lstat(child)
		if err != nil || info.Mode()&(fs.ModeSymlink|fs.ModeIrregular) != 0 {
			continue
		}
		if info.Mode().IsRegular() || info.IsDir() && !s.hiddenDirectory(ctx, child) {
			return false
		}
	}
	return true
}
