package gitdiff

import (
	"bytes"
	"context"
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"fmt"
	"io"
	"io/fs"
	"os"
	"os/exec"
	"path/filepath"
	"sort"
	"strings"
	"sync"
	"time"
	"unicode/utf8"

	"github.com/markport/markport/internal/files"
)

const maxOutput = 10 << 20

var (
	ErrUnavailable = errors.New("Git is unavailable")
	ErrNoChange    = errors.New("file has no changes")
	ErrTooLarge    = errors.New("Git output exceeds 10 MiB")
)

type Change struct {
	Path        string   `json:"path"`
	Status      string   `json:"status"`
	Revision    string   `json:"revision"`
	Added       *int     `json:"added"`
	Deleted     *int     `json:"deleted"`
	Staging     string   `json:"staging"`
	GitStatuses []string `json:"gitStatuses"`
	noNetChange bool
	baseMissing bool
}

type lineCounts struct{ added, deleted *int }

var statsCache = struct {
	sync.Mutex
	values map[string]lineCounts
}{values: make(map[string]lineCounts)}

type Listing struct {
	Available bool     `json:"available"`
	Reason    string   `json:"reason,omitempty"`
	RootID    string   `json:"rootId,omitempty"`
	Base      string   `json:"base,omitempty"`
	Commit    string   `json:"commit,omitempty"`
	Changes   []Change `json:"changes"`
}

type Diff struct {
	Path  string `json:"path"`
	Kind  string `json:"kind"`
	Patch string `json:"patch"`
}

type repository struct {
	store  *files.Store
	root   string
	prefix string
	unborn bool
	head   string
}

type limitedBuffer struct {
	// A named field prevents io.Copy from selecting bytes.Buffer.ReadFrom,
	// which would bypass the output limit enforced by Write.
	buffer   bytes.Buffer
	overflow bool
}

func (b *limitedBuffer) Write(p []byte) (int, error) {
	if b.buffer.Len()+len(p) > maxOutput {
		b.overflow = true
		return 0, ErrTooLarge
	}
	return b.buffer.Write(p)
}

var gitExecutable = sync.OnceValues(func() (string, error) { return exec.LookPath("git") })

func run(ctx context.Context, dir string, args ...string) ([]byte, error) {
	return runCommand(ctx, dir, false, args...)
}

func runCommand(ctx context.Context, dir string, allowDiffExit bool, args ...string) ([]byte, error) {
	return runInput(ctx, dir, allowDiffExit, nil, args...)
}

func runInput(ctx context.Context, dir string, allowDiffExit bool, input []byte, args ...string) ([]byte, error) {
	ctx, cancel := context.WithTimeout(ctx, 5*time.Second)
	defer cancel()
	arguments := []string{"--no-pager"}
	if args[0] != "check-ignore" { // check-ignore rejects the literal-pathspecs option
		arguments = append(arguments, "--literal-pathspecs")
	}
	arguments = append(append(arguments, "-C", dir), args...)
	executable, err := gitExecutable()
	if err != nil {
		return nil, err
	}
	cmd := exec.CommandContext(ctx, executable, arguments...)
	cmd.Env = make([]string, 0, len(os.Environ())+1)
	for _, value := range os.Environ() {
		if !strings.HasPrefix(strings.ToUpper(value), "GIT_") {
			cmd.Env = append(cmd.Env, value)
		}
	}
	cmd.Env = append(cmd.Env, "GIT_OPTIONAL_LOCKS=0", "GIT_TERMINAL_PROMPT=0")
	if input != nil {
		cmd.Stdin = bytes.NewReader(input)
	}
	var output limitedBuffer
	var stderr limitedBuffer
	cmd.Stdout, cmd.Stderr = &output, &stderr
	err = cmd.Run()
	if ctx.Err() != nil {
		return nil, ctx.Err()
	}
	if output.overflow || stderr.overflow {
		return nil, ErrTooLarge
	}
	var exit *exec.ExitError
	if allowDiffExit && errors.As(err, &exit) && exit.ExitCode() == 1 {
		return output.buffer.Bytes(), nil
	}
	if err != nil {
		return nil, fmt.Errorf("git %s: %w", args[0], err)
	}
	return output.buffer.Bytes(), nil
}

func discover(ctx context.Context, store *files.Store) (repository, string, error) {
	if _, err := gitExecutable(); err != nil {
		return repository{}, "git_unavailable", nil
	}
	output, err := run(ctx, store.Path, "rev-parse", "--show-toplevel")
	if err != nil {
		if errors.Is(err, context.DeadlineExceeded) || errors.Is(err, context.Canceled) || errors.Is(err, ErrTooLarge) {
			return repository{}, "", err
		}
		return repository{}, "not_repository", nil
	}
	root, err := filepath.EvalSymlinks(strings.TrimSpace(string(output)))
	if err != nil {
		return repository{}, "not_repository", nil
	}
	rel, err := filepath.Rel(root, store.Path)
	if err != nil || rel == ".." || strings.HasPrefix(rel, ".."+string(filepath.Separator)) {
		return repository{}, "not_repository", nil
	}
	prefix := ""
	if rel != "." {
		prefix = filepath.ToSlash(rel) + "/"
	}
	head, err := run(ctx, root, "rev-parse", "--verify", "HEAD")
	if errors.Is(err, context.DeadlineExceeded) || errors.Is(err, context.Canceled) || errors.Is(err, ErrTooLarge) {
		return repository{}, "", err
	}
	return repository{store: store, root: root, prefix: prefix, unborn: err != nil, head: strings.TrimSpace(string(head))}, "", nil
}

func (repo repository) path(name string) string { return repo.prefix + name }
func resolveBase(ctx context.Context, repo repository, base string) (repository, string, error) {
	if base == "" {
		return repo, "", nil
	}
	if repo.unborn || len(base) < 7 || len(base) > 64 {
		return repository{}, "", ErrCommitNotFound
	}
	for _, c := range base {
		if !((c >= '0' && c <= '9') || (c >= 'a' && c <= 'f') || (c >= 'A' && c <= 'F')) {
			return repository{}, "", ErrCommitNotFound
		}
	}
	resolved, err := run(ctx, repo.root, "rev-parse", "--verify", base+"^{commit}")
	if err != nil {
		if errors.Is(err, context.DeadlineExceeded) || errors.Is(err, context.Canceled) || errors.Is(err, ErrTooLarge) {
			return repository{}, "", err
		}
		return repository{}, "", ErrCommitNotFound
	}
	id := strings.TrimSpace(string(resolved))
	if !validCommitID(id) {
		return repository{}, "", ErrCommitNotFound
	}
	if _, err := run(ctx, repo.root, "merge-base", "--is-ancestor", id, repo.head); err != nil {
		if errors.Is(err, context.DeadlineExceeded) || errors.Is(err, context.Canceled) || errors.Is(err, ErrTooLarge) {
			return repository{}, "", err
		}
		return repository{}, "", ErrCommitNotFound
	}
	repo.head = id
	return repo, id, nil
}
func (repo repository) scope() string {
	if repo.prefix == "" {
		return "."
	}
	return repo.prefix
}

func visible(store *files.Store, name string, deleted bool) bool {
	if _, err := store.Parts(name); err != nil {
		return false
	}
	f, err := store.Open(name)
	if err == nil {
		_ = f.Close()
		return true
	}
	return deleted && errors.Is(err, fs.ErrNotExist)
}

func names(output []byte, withStatus bool) ([]Change, error) {
	fields := bytes.Split(output, []byte{0})
	changes := make([]Change, 0, len(fields)/2)
	if len(fields) == 0 || len(fields[len(fields)-1]) != 0 {
		return nil, fmt.Errorf("malformed Git response")
	}
	fields = fields[:len(fields)-1]
	step := 1
	if withStatus {
		step = 2
	}
	if len(fields)%step != 0 {
		return nil, fmt.Errorf("malformed Git response")
	}
	for i := 0; i < len(fields); i += step {
		status := "added"
		if withStatus {
			switch string(fields[i]) {
			case "A":
				status = "added"
			case "D":
				status = "deleted"
			case "M", "T", "U":
				status = "modified"
			default:
				return nil, fmt.Errorf("unexpected Git status")
			}
		}
		name := string(fields[i+step-1])
		if name == "" {
			return nil, fmt.Errorf("malformed Git response")
		}
		changes = append(changes, Change{Path: name, Status: status})
	}
	return changes, nil
}

type localChange struct {
	staged, unstaged, untracked, conflicted bool
	statuses                                []string
}

func (change localChange) staging() string {
	switch {
	case change.conflicted:
		return "conflicted"
	case change.staged && (change.unstaged || change.untracked):
		return "mixed"
	case change.staged:
		return "staged"
	case change.untracked:
		return "untracked"
	case change.unstaged:
		return "unstaged"
	default:
		return "clean"
	}
}

func localChanges(output []byte) (map[string]localChange, error) {
	result := make(map[string]localChange)
	if len(output) == 0 {
		return result, nil
	}
	if output[len(output)-1] != 0 {
		return nil, fmt.Errorf("malformed Git status")
	}
	for _, record := range bytes.Split(output[:len(output)-1], []byte{0}) {
		if len(record) < 4 || record[2] != ' ' {
			return nil, fmt.Errorf("malformed Git status")
		}
		x, y := record[0], record[1]
		name := string(record[3:])
		change := result[name]
		change.statuses = append(change.statuses, string(record[:2]))
		switch string(record[:2]) {
		case "??":
			change.untracked = true
		case "DD", "AU", "UD", "UA", "DU", "AA", "UU":
			change.conflicted = true
		default:
			if !strings.ContainsRune(" AMDT", rune(x)) || !strings.ContainsRune(" AMDT", rune(y)) || x == ' ' && y == ' ' {
				return nil, fmt.Errorf("unexpected Git status")
			}
			change.staged = change.staged || x != ' '
			change.unstaged = change.unstaged || y != ' '
		}
		result[name] = change
	}
	return result, nil
}

func collect(ctx context.Context, store *files.Store, repo repository, withStats bool, target string) ([]Change, error) {
	scope := repo.scope()
	if target != "" {
		scope = repo.path(target)
	}
	status, err := run(ctx, repo.root, "status", "--porcelain=v1", "-z", "--untracked-files=all", "--no-renames", "--", scope)
	if err != nil {
		return nil, err
	}
	local, err := localChanges(status)
	if err != nil {
		return nil, err
	}
	var tracked []Change
	if repo.unborn {
		output, err := run(ctx, repo.root, "ls-files", "--cached", "-z", "--", scope)
		if err != nil {
			return nil, err
		}
		tracked, err = names(output, false)
		if err != nil {
			return nil, err
		}
	} else {
		output, err := run(ctx, repo.root, "diff", "--name-status", "-z", "--no-renames", "--no-ext-diff", "--no-textconv", repo.head, "--", scope)
		if err != nil {
			return nil, err
		}
		tracked, err = names(output, true)
		if err != nil {
			return nil, err
		}
	}
	output, err := run(ctx, repo.root, "ls-files", "--others", "--exclude-standard", "-z", "--", scope)
	if err != nil {
		return nil, err
	}
	untracked, err := names(output, false)
	if err != nil {
		return nil, err
	}
	all := append(tracked, untracked...)
	unique := make(map[string]Change, len(all))
	for _, change := range all {
		if !strings.HasPrefix(change.Path, repo.prefix) {
			continue
		}
		change.Path = strings.TrimPrefix(change.Path, repo.prefix)
		if visible(store, change.Path, change.Status == "deleted") {
			if previous, ok := unique[change.Path]; ok && previous.Status == "deleted" && change.Status == "added" {
				change.Status = "modified"
				// A staged deletion followed by recreating the file can also cancel out.
				change.noNetChange, err = restoredFile(ctx, store, repo, change.Path)
				if err != nil {
					return nil, err
				}
			}
			unique[change.Path] = change
		}
	}
	// Include index/worktree changes even when they cancel out against the base.
	for path := range local {
		if !strings.HasPrefix(path, repo.prefix) {
			continue
		}
		name := strings.TrimPrefix(path, repo.prefix)
		if _, exists := unique[name]; exists {
			continue
		}
		change := Change{Path: name, Status: "modified", noNetChange: true}
		file, openErr := store.Open(name)
		if openErr == nil {
			_ = file.Close()
		} else if errors.Is(openErr, fs.ErrNotExist) && visible(store, name, true) {
			change.Status = "deleted"
			change.baseMissing = repo.unborn
		} else {
			continue
		}
		unique[name] = change
	}
	paths := make([]string, 0, len(unique))
	for name, change := range unique {
		if change.Status != "added" {
			paths = append(paths, repo.path(name))
		}
	}
	blobs, err := headBlobs(ctx, repo, paths)
	if err != nil {
		return nil, err
	}
	result := make([]Change, 0, len(unique))
	for _, change := range unique {
		if change.noNetChange && change.Status == "deleted" {
			change.baseMissing = blobs[repo.path(change.Path)] == ""
		}
		state := local[repo.path(change.Path)]
		change.Staging = state.staging()
		change.GitStatuses = append([]string{}, state.statuses...)
		sort.Slice(change.GitStatuses, func(i, j int) bool {
			if change.GitStatuses[i] == "??" {
				return false
			}
			if change.GitStatuses[j] == "??" {
				return true
			}
			return change.GitStatuses[i] < change.GitStatuses[j]
		})
		if err := fingerprint(ctx, store, &change, blobs[repo.path(change.Path)]); err != nil {
			return nil, err
		}
		if withStats {
			counts := countChange(ctx, store, repo, change)
			change.Added, change.Deleted = counts.added, counts.deleted
		}
		result = append(result, change)
	}
	sort.Slice(result, func(i, j int) bool { return result[i].Path < result[j].Path })
	return result, nil
}

func restoredFile(ctx context.Context, store *files.Store, repo repository, name string) (bool, error) {
	old, err := run(ctx, repo.root, "cat-file", "blob", repo.head+":"+repo.path(name))
	if errors.Is(err, ErrTooLarge) {
		return false, nil
	}
	if err != nil {
		return false, err
	}
	file, err := store.Open(name)
	if err != nil {
		return false, err
	}
	defer file.Close()
	hash := sha256.New()
	if _, err := io.Copy(hash, file); err != nil {
		return false, err
	}
	oldHash := sha256.Sum256(old)
	if !bytes.Equal(hash.Sum(nil), oldHash[:]) {
		return false, nil
	}
	entry, err := run(ctx, repo.root, "ls-tree", "-z", repo.head, "--", repo.path(name))
	if err != nil {
		return false, err
	}
	info, err := file.Stat()
	if err != nil {
		return false, err
	}
	return strings.HasPrefix(string(entry), "100755 ") == (info.Mode().Perm()&0111 != 0), nil
}

// headBlobs bounds both argument count and bytes (including Windows' command
// line limit). NUL records and literal pathspecs preserve unusual filenames.
func headBlobs(ctx context.Context, repo repository, paths []string) (map[string]string, error) {
	blobs := make(map[string]string, len(paths))
	if repo.unborn {
		return blobs, nil
	}
	sort.Strings(paths)
	for len(paths) > 0 {
		count, size := 0, 0
		for count < len(paths) && count < 500 {
			cost := len(paths[count])*2 + 3
			if count > 0 && size+cost > 24000 {
				break
			}
			size += cost
			count++
		}
		args := append([]string{"ls-tree", "-z", repo.head, "--"}, paths[:count]...)
		output, err := run(ctx, repo.root, args...)
		if err != nil {
			return nil, err
		}
		for _, record := range bytes.Split(output, []byte{0}) {
			if len(record) == 0 {
				continue
			}
			metadata, name, ok := bytes.Cut(record, []byte{'\t'})
			fields := bytes.Fields(metadata)
			if !ok || len(fields) != 3 {
				return nil, errors.New("malformed Git tree")
			}
			blobs[string(name)] = string(fields[2]) + "\n"
		}
		paths = paths[count:]
	}
	return blobs, nil
}

func fingerprint(ctx context.Context, store *files.Store, change *Change, blob string) error {
	hash := sha256.New()
	_, _ = io.WriteString(hash, change.Status+"\x00")
	if change.Status != "added" && !change.baseMissing {
		if blob == "" {
			return errors.New("missing Git base blob")
		}
		_, _ = io.WriteString(hash, blob)
	}
	if change.Status != "deleted" {
		file, err := store.Open(change.Path)
		if err != nil {
			return err
		}
		defer file.Close()
		info, err := file.Stat()
		if err != nil {
			return err
		}
		digest, err := worktreeHash(ctx, file, info, filepath.Join(store.Path, change.Path))
		if err != nil {
			return err
		}
		_, _ = hash.Write(digest[:])
		// Mode and staging changes also invalidate a reviewed change.
		_, _ = fmt.Fprintf(hash, "\x00%d", info.Mode().Perm()&0111)
	}
	_, _ = io.WriteString(hash, "\x00"+change.Staging+"\x00"+strings.Join(change.GitStatuses, "\x00"))
	change.Revision = hex.EncodeToString(hash.Sum(nil))
	return ctx.Err()
}

func List(ctx context.Context, store *files.Store) (Listing, error) {
	return ListAt(ctx, store, "")
}

func ListAt(ctx context.Context, store *files.Store, base string) (Listing, error) {
	repo, reason, err := discover(ctx, store)
	if err != nil {
		return Listing{}, err
	}
	if reason != "" {
		return Listing{Available: false, Reason: reason, Changes: []Change{}}, nil
	}
	repo, base, err = resolveBase(ctx, repo, base)
	if err != nil {
		return Listing{}, err
	}
	changes, err := collect(ctx, store, repo, true, "")
	identity := store.Path
	if base != "" {
		identity += "\x00" + base
	}
	rootID := sha256.Sum256([]byte(identity))
	return Listing{Available: true, RootID: hex.EncodeToString(rootID[:]), Base: base, Commit: repo.head, Changes: changes}, err
}

func File(ctx context.Context, store *files.Store, name string) (Diff, error) {
	return FileAt(ctx, store, "", name)
}

func FileAt(ctx context.Context, store *files.Store, base, name string) (Diff, error) {
	if _, err := store.Parts(name); err != nil {
		return Diff{}, err
	}
	repo, reason, err := discover(ctx, store)
	if err != nil {
		return Diff{}, err
	}
	if reason != "" {
		return Diff{}, ErrUnavailable
	}
	repo, _, err = resolveBase(ctx, repo, base)
	if err != nil {
		return Diff{}, err
	}
	changes, err := collect(ctx, store, repo, false, name)
	if err != nil {
		return Diff{}, err
	}
	var change *Change
	for i := range changes {
		if changes[i].Path == name {
			change = &changes[i]
			break
		}
	}
	if change == nil {
		return Diff{}, ErrNoChange
	}
	if change.noNetChange {
		return textDiff(name, "")
	}
	return changeDiff(ctx, store, repo, name, change.Status)
}

func changeDiff(ctx context.Context, store *files.Store, repo repository, name, status string) (Diff, error) {
	var oldContent []byte
	var err error
	if !repo.unborn && status != "added" {
		oldContent, err = run(ctx, repo.root, "cat-file", "blob", repo.head+":"+repo.path(name))
		if err != nil {
			return Diff{}, err
		}
	}
	var newContent []byte
	if status != "deleted" {
		current, readErr := store.ReadText(name)
		if errors.Is(readErr, files.ErrBinary) {
			return Diff{Path: name, Kind: "binary"}, nil
		}
		if readErr != nil {
			return Diff{}, readErr
		}
		newContent = []byte(current)
	}
	if !validText(oldContent) {
		return Diff{Path: name, Kind: "binary"}, nil
	}
	if status == "added" {
		return textDiff(name, addedPatch(name, string(newContent)))
	}
	if status == "deleted" {
		return textDiff(name, deletedPatch(name, string(oldContent)))
	}
	if bytes.Equal(oldContent, newContent) {
		return textDiff(name, fmt.Sprintf("diff --git a/%s b/%s\nFile metadata changed.\n", name, name))
	}
	patch, err := compareSnapshots(ctx, repo.root, name, oldContent, newContent)
	if err != nil {
		return Diff{}, err
	}
	return textDiff(name, patch)
}

func countChange(ctx context.Context, store *files.Store, repo repository, change Change) lineCounts {
	if change.noNetChange {
		zero := 0
		return lineCounts{&zero, &zero}
	}
	key := store.Path + "\x00" + change.Path + "\x00" + change.Revision
	statsCache.Lock()
	if cached, ok := statsCache.values[key]; ok {
		statsCache.Unlock()
		return cached
	}
	statsCache.Unlock()
	counts, err := computeLineCounts(ctx, store, repo, change)
	if err != nil && !errors.Is(err, ErrTooLarge) {
		return counts
	}
	statsCache.Lock()
	if len(statsCache.values) >= 4000 {
		statsCache.values = make(map[string]lineCounts)
	}
	statsCache.values[key] = counts
	statsCache.Unlock()
	return counts
}

func splitDiffLines(content string) []string {
	if content == "" {
		return nil
	}
	lines := strings.SplitAfter(content, "\n")
	if len(lines) > 0 && lines[len(lines)-1] == "" {
		lines = lines[:len(lines)-1]
	}
	return lines
}

// myersLineCounts computes exact added/deleted line counts in memory using Myers'
// O(ND) shortest edit script algorithm. Returns ok=false if the edit distance
// exceeds maxEditDistance so callers can fall back to git diff.
func myersLineCounts(oldLines, newLines []string) (added, deleted int, ok bool) {
	for len(oldLines) > 0 && len(newLines) > 0 && oldLines[0] == newLines[0] {
		oldLines = oldLines[1:]
		newLines = newLines[1:]
	}
	for len(oldLines) > 0 && len(newLines) > 0 && oldLines[len(oldLines)-1] == newLines[len(newLines)-1] {
		oldLines = oldLines[:len(oldLines)-1]
		newLines = newLines[:len(newLines)-1]
	}
	n, m := len(oldLines), len(newLines)
	if n == 0 || m == 0 {
		return m, n, true
	}
	const maxEditDistance = 2000
	limit := min(n+m, maxEditDistance)
	offset := limit
	v := make([]int, 2*limit+1)
	for d := 0; d <= limit; d++ {
		for k := -d; k <= d; k += 2 {
			var x int
			if k == -d || (k != d && v[offset+k-1] < v[offset+k+1]) {
				x = v[offset+k+1]
			} else {
				x = v[offset+k-1] + 1
			}
			y := x - k
			for x < n && y < m && oldLines[x] == newLines[y] {
				x++
				y++
			}
			v[offset+k] = x
			if x >= n && y >= m {
				return (d + m - n) / 2, (d - m + n) / 2, true
			}
		}
	}
	return 0, 0, false
}

func computeLineCounts(ctx context.Context, store *files.Store, repo repository, change Change) (lineCounts, error) {
	var oldContent []byte
	var err error
	if !repo.unborn && change.Status != "added" {
		oldContent, err = run(ctx, repo.root, "cat-file", "blob", repo.head+":"+repo.path(change.Path))
		if err != nil {
			return lineCounts{}, err
		}
	}
	var newContent []byte
	if change.Status != "deleted" {
		current, readErr := store.ReadText(change.Path)
		if errors.Is(readErr, files.ErrBinary) {
			return lineCounts{}, nil
		}
		if readErr != nil {
			return lineCounts{}, readErr
		}
		newContent = []byte(current)
	}
	if !validText(oldContent) {
		return lineCounts{}, nil
	}
	if change.Status == "added" {
		added, deleted := len(splitDiffLines(string(newContent))), 0
		return lineCounts{&added, &deleted}, nil
	}
	if change.Status == "deleted" {
		added, deleted := 0, len(splitDiffLines(string(oldContent)))
		return lineCounts{&added, &deleted}, nil
	}
	if bytes.Equal(oldContent, newContent) {
		added, deleted := 0, 0
		return lineCounts{&added, &deleted}, nil
	}
	if added, deleted, ok := myersLineCounts(splitDiffLines(string(oldContent)), splitDiffLines(string(newContent))); ok {
		return lineCounts{&added, &deleted}, nil
	}
	patch, err := compareSnapshots(ctx, repo.root, change.Path, oldContent, newContent)
	if err != nil {
		return lineCounts{}, err
	}
	if len(patch) > maxOutput {
		return lineCounts{}, ErrTooLarge
	}
	added, deleted := 0, 0
	inHunk := false
	for _, line := range strings.Split(patch, "\n") {
		if strings.HasPrefix(line, "@@ ") {
			inHunk = true
			continue
		}
		if !inHunk {
			continue
		}
		if strings.HasPrefix(line, "+") {
			added++
		}
		if strings.HasPrefix(line, "-") {
			deleted++
		}
	}
	return lineCounts{&added, &deleted}, nil
}

func validText(content []byte) bool {
	if !utf8.Valid(content) {
		return false
	}
	for _, c := range content {
		if c < 0x20 && c != '\n' && c != '\r' && c != '\t' && c != '\f' {
			return false
		}
	}
	return true
}

func textDiff(name, patch string) (Diff, error) {
	if len(patch) > maxOutput {
		return Diff{}, ErrTooLarge
	}
	return Diff{Path: name, Kind: "text", Patch: patch}, nil
}

func compareSnapshots(ctx context.Context, root, name string, oldContent, newContent []byte) (string, error) {
	dir, err := os.MkdirTemp("", "markport-diff-")
	if err != nil {
		return "", err
	}
	defer os.RemoveAll(dir)
	before := filepath.Join(dir, "before")
	after := filepath.Join(dir, "after")
	if err := os.WriteFile(before, oldContent, 0600); err != nil {
		return "", err
	}
	if err := os.WriteFile(after, newContent, 0600); err != nil {
		return "", err
	}
	output, err := runCommand(ctx, root, true, "diff", "--no-index", "--no-color", "--no-ext-diff", "--no-textconv", "--", before, after)
	if err != nil {
		return "", err
	}
	patch := string(output)
	start := strings.Index(patch, "\n@@ ")
	if start < 0 {
		return fmt.Sprintf("diff --git a/%s b/%s\nFile content changed.\n", name, name), nil
	}
	return fmt.Sprintf("diff --git a/%s b/%s\n--- a/%s\n+++ b/%s%s", name, name, name, name, patch[start:]), nil
}

func addedPatch(name, content string) string {
	lines := strings.SplitAfter(content, "\n")
	if len(lines) > 0 && lines[len(lines)-1] == "" {
		lines = lines[:len(lines)-1]
	}
	var b strings.Builder
	fmt.Fprintf(&b, "diff --git a/%s b/%s\nnew file mode 100644\n--- /dev/null\n+++ b/%s\n@@ -0,0 +1,%d @@\n", name, name, name, len(lines))
	for _, line := range lines {
		b.WriteByte('+')
		b.WriteString(line)
		if !strings.HasSuffix(line, "\n") {
			b.WriteString("\n\\ No newline at end of file\n")
		}
	}
	return b.String()
}

func deletedPatch(name, content string) string {
	lines := strings.SplitAfter(content, "\n")
	if len(lines) > 0 && lines[len(lines)-1] == "" {
		lines = lines[:len(lines)-1]
	}
	var b strings.Builder
	fmt.Fprintf(&b, "diff --git a/%s b/%s\ndeleted file mode 100644\n--- a/%s\n+++ /dev/null\n@@ -1,%d +0,0 @@\n", name, name, name, len(lines))
	for _, line := range lines {
		b.WriteByte('-')
		b.WriteString(line)
		if !strings.HasSuffix(line, "\n") {
			b.WriteString("\n\\ No newline at end of file\n")
		}
	}
	return b.String()
}

// Branch returns the current branch, or a short commit identifier for detached HEAD.
func Branch(ctx context.Context, dir string) string {
	if out, err := run(ctx, dir, "symbolic-ref", "--quiet", "--short", "HEAD"); err == nil {
		return strings.TrimSpace(string(out))
	}
	if out, err := run(ctx, dir, "rev-parse", "--short", "HEAD"); err == nil {
		return "detached @ " + strings.TrimSpace(string(out))
	}
	return ""
}
