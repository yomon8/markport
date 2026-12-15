package gitdiff

import (
	"bytes"
	"context"
	"slices"
	"sort"
	"strings"

	"github.com/markport/markport/internal/files"
)

// Ignored returns the entries of names (slash-separated, relative to the store
// root) that Git ignores. One git process checks every name. When Git or the
// repository is unavailable it returns no names, so callers keep working.
func Ignored(ctx context.Context, store *files.Store, names []string) ([]string, error) {
	if len(names) == 0 {
		return nil, nil
	}
	repo, reason, err := discover(ctx, store)
	if err != nil || reason != "" {
		return nil, err
	}
	return repo.ignored(ctx, names)
}

// NewIgnoreChecker discovers the repository once for a series of path batches.
func NewIgnoreChecker(ctx context.Context, store *files.Store) (files.IgnoreChecker, error) {
	repo, reason, err := discover(ctx, store)
	if err != nil {
		return nil, err
	}
	if reason != "" {
		return func(context.Context, []string) ([]string, error) { return nil, nil }, nil
	}
	// The index lookup in check-ignore can cost seconds per batch on a
	// large index, and fails for paths inside submodules. Apply rules
	// without it, then look up tracked exceptions once per search.
	var tracked map[string]bool
	return func(ctx context.Context, names []string) ([]string, error) {
		ignored, err := repo.ignored(ctx, names, "--no-index")
		if err != nil || len(ignored) == 0 {
			return nil, err
		}
		if tracked == nil {
			cached, err := run(ctx, repo.root, "ls-files", "-z", "--cached", "--ignored", "--exclude-standard")
			if err != nil {
				return nil, err
			}
			tracked = make(map[string]bool)
			for name := range strings.SplitSeq(string(cached), "\x00") {
				if name != "" && strings.HasPrefix(name, repo.prefix) {
					tracked[strings.TrimPrefix(name, repo.prefix)] = true
				}
			}
		}
		return slices.DeleteFunc(ignored, func(name string) bool { return tracked[name] }), nil
	}, nil
}

func (repo repository) ignored(ctx context.Context, names []string, flags ...string) ([]string, error) {
	var input bytes.Buffer
	for _, name := range names {
		// The "./" prefix stops names such as ":x" from being read as pathspec magic.
		input.WriteString("./" + repo.path(name))
		input.WriteByte(0)
	}
	args := append([]string{"check-ignore", "--stdin", "-z"}, flags...)
	output, err := runInput(ctx, repo.root, true, input.Bytes(), args...)
	if err != nil {
		return nil, err
	}
	ignored := make([]string, 0)
	for _, item := range strings.Split(string(output), "\x00") {
		item = strings.TrimPrefix(item, "./")
		if item == "" || !strings.HasPrefix(item, repo.prefix) {
			continue
		}
		ignored = append(ignored, strings.TrimPrefix(item, repo.prefix))
	}
	sort.Strings(ignored)
	return ignored, nil
}
