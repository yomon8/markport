package server

import (
	"context"

	"github.com/markport/markport/internal/files"
	"github.com/markport/markport/internal/gitdiff"
)

// Keep the last successful snapshot on Git errors. In particular, a canceled
// request must not re-enable access to a previously hidden checkout.
func (s *Server) refreshWorktrees(ctx context.Context) bool {
	s.worktreeMu.Lock()
	defer s.worktreeMu.Unlock()
	paths, err := gitdiff.NestedWorktrees(ctx, s.Files.Path)
	if err != nil || !s.Files.SetWorktrees(paths) {
		return false
	}
	s.invalidateSearch()
	s.watchMu.RLock()
	watcher := s.watcher
	s.watchMu.RUnlock()
	if watcher != nil {
		watcher.RefreshWorktrees()
	}
	return true
}

// A deep link can arrive before the initial watch scan or before a checkout's
// creation event. Check for a linked checkout before opening the requested file.
func (s *Server) validateFilePath(ctx context.Context, name string) error {
	if _, err := files.Parts(name); err != nil {
		return err
	}
	if s.Files.InWorktree(name) || s.Files.HasGitFileAncestor(name) {
		s.refreshWorktrees(ctx)
		if s.Files.InWorktree(name) {
			return files.ErrPath
		}
	}
	return nil
}
