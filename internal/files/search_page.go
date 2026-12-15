package files

import (
	"context"
	"errors"
	"io"
	"io/fs"
	"path"
	"slices"
	"strings"
)

// SearchCursor points to the last emitted line. Counts include its file, even
// when a later page needs to reopen that file to finish scanning it.
type SearchCursor struct {
	Path           string
	Line           int
	Ignored        bool
	FilesScanned   int
	BytesRead      int64
	IgnoredSkipped int
}

// IgnoreChecker returns the sorted subset of paths ignored by Git.
type IgnoreChecker func(context.Context, []string) ([]string, error)

// SearchPage visits ordinary paths first, then (if requested) ignored paths.
// A second walk avoids retaining an arbitrarily large list of ignored paths.
func (s *Store) SearchPage(ctx context.Context, opts SearchOptions, includeIgnored bool, start SearchCursor, check IgnoreChecker, report func(ContentSearch) error) (SearchCursor, error) {
	result := ContentSearch{FilesScanned: start.FilesScanned, BytesRead: start.BytesRead, IgnoredSkipped: start.IgnoredSkipped}
	scan, err := s.newSearchScanner(ctx, opts, &result, true)
	if err != nil {
		return SearchCursor{}, err
	}
	if err := report(result); err != nil {
		return SearchCursor{}, err
	}

	// A resumed ordinary pass might already have skipped ignored paths.
	haveIgnored := start.Path != ""
	for deferred := start.Ignored; ; deferred = true {
		err := s.walkSearchBatches(ctx, opts.Folder, start.Path, func(batch []string) error {
			ignored, err := check(ctx, batch)
			if err != nil {
				return err
			}
			haveIgnored = haveIgnored || len(ignored) > 0
			for _, name := range batch {
				if err := ctx.Err(); err != nil {
					return err
				}
				if s.InWorktree(name) {
					continue
				}
				_, skip := slices.BinarySearch(ignored, name)
				if skip && !includeIgnored {
					result.IgnoredSkipped++
				}
				if skip == deferred {
					after := 0
					if name == start.Path {
						after = start.Line
					}
					if err := scan(name, after); err != nil {
						return err
					}
					if result.Limit == "matches" {
						return errPageFull
					}
				}
				if err := report(result); err != nil {
					return err
				}
			}
			return nil
		})
		if errors.Is(err, errPageFull) {
			last := result.Matches[len(result.Matches)-1]
			if err := report(result); err != nil {
				return SearchCursor{}, err
			}
			return SearchCursor{Path: last.Path, Line: last.Line, Ignored: deferred, FilesScanned: result.FilesScanned, BytesRead: result.BytesRead, IgnoredSkipped: result.IgnoredSkipped}, nil
		}
		if err != nil {
			return SearchCursor{}, err
		}
		if deferred || !includeIgnored || !haveIgnored {
			break
		}
		start = SearchCursor{}
	}
	return SearchCursor{}, ctx.Err()
}

var errPageFull = errors.New("search page full")

// Sort each directory with trailing slashes on subdirectories to produce
// global path order. Skip entire earlier subtrees on continuation.
func (s *Store) walkSearchBatches(ctx context.Context, folder, from string, visit func([]string) error) error {
	const batchSize = 2048
	batch := make([]string, 0, batchSize)
	var size int
	var walk func(string) error
	walk = func(dir string) error {
		if err := ctx.Err(); err != nil {
			return err
		}
		f, err := s.OpenDir(dir)
		if err != nil {
			if dir != folder && (errors.Is(err, fs.ErrNotExist) || errors.Is(err, ErrPath)) {
				return nil
			}
			return err
		}
		var names []string
		for {
			entries, err := f.ReadDir(batchSize)
			for _, e := range entries {
				name := e.Name()
				if Excluded(name) {
					continue
				}
				if e.IsDir() {
					name += "/"
				} else if !e.Type().IsRegular() {
					continue
				}
				names = append(names, name)
			}
			if err != nil || ctx.Err() != nil {
				_ = f.Close()
				if ctx.Err() != nil {
					return ctx.Err()
				}
				if !errors.Is(err, io.EOF) {
					return err
				}
				break
			}
		}
		slices.Sort(names)
		for _, name := range names {
			if err := ctx.Err(); err != nil {
				return err
			}
			rel := path.Join(dir, name)
			if s.InWorktree(rel) {
				continue
			}
			if strings.HasSuffix(name, "/") {
				if rel+"/" < from && !strings.HasPrefix(from, rel+"/") {
					continue
				}
				if err := walk(rel); err != nil {
					return err
				}
			} else if rel >= from {
				batch = append(batch, rel)
				size += len(rel)
				if len(batch) == batchSize || size >= 1<<20 {
					if err := visit(batch); err != nil {
						return err
					}
					batch = batch[:0]
					size = 0
				}
			}
		}
		return nil
	}
	if err := walk(folder); err != nil {
		return err
	}
	if len(batch) > 0 {
		return visit(batch)
	}
	return nil
}
