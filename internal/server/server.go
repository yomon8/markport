package server

import (
	"bytes"
	"context"
	"crypto/rand"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"encoding/xml"
	"errors"
	"fmt"
	"io"
	"io/fs"
	"mime"
	"net"
	"net/http"
	"net/netip"
	"net/url"
	"os"
	"path"
	"strconv"
	"strings"
	"sync"
	"sync/atomic"
	"time"

	"github.com/markport/markport/internal/config"
	"github.com/markport/markport/internal/discovery"
	"github.com/markport/markport/internal/files"
	"github.com/markport/markport/internal/gitdiff"
	"github.com/markport/markport/internal/render"
	"github.com/markport/markport/internal/restart"
	"github.com/markport/markport/internal/web"
)

const (
	maxAssetSize          = 32 << 20
	maxPastedMarkdownSize = 1 << 20
	maxRenderRequestSize  = 8 << 20
)

var imageContentTypes = map[string]string{
	".png": "image/png", ".jpg": "image/jpeg", ".jpeg": "image/jpeg",
	".gif": "image/gif", ".webp": "image/webp", ".svg": "image/svg+xml",
}

func imageContentType(name string) (string, bool) {
	contentType, ok := imageContentTypes[strings.ToLower(path.Ext(name))]
	return contentType, ok
}

type Server struct {
	Files               *files.Store
	Host                string
	Port                int
	UI                  *config.UI
	Title               string
	WorkingDirectory    string
	Version             string
	Registry            *discovery.Registry
	DiscoveryError      string
	Restart             *RestartControl
	instance            string
	static              http.Handler
	worktreeMu          sync.Mutex
	searchMu            sync.Mutex
	searchTag           string
	searchPaths         []string
	searchIgnored       []string
	searchExpires       time.Time
	searchFlight        chan struct{}
	searchWorktrees     string
	searchErr           error
	searchDirectoryTags map[string]string
	searchGeneration    uint64
	watchMu             sync.RWMutex
	watchOnce           sync.Once
	watcher             *files.Watcher
	watchCancel         context.CancelFunc
	watchDone           chan struct{}
	watchErrors         chan error
	eventClients        atomic.Int32
	eventSubscribers    map[uint64]chan files.ChangeBatch
	nextEventSubscriber uint64
	gitWatchMu          sync.Mutex
	gitWatchReady       bool
}

func New(store *files.Store, host string, port int) (*Server, error) {
	dist, err := fs.Sub(web.Dist, "dist")
	if err != nil {
		return nil, err
	}
	instance := make([]byte, 16)
	if _, err := rand.Read(instance); err != nil {
		return nil, err
	}
	return &Server{Files: store, Host: host, Port: port, instance: hex.EncodeToString(instance), static: http.FileServer(http.FS(dist))}, nil
}

func (s *Server) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("X-Content-Type-Options", "nosniff")
	if !validHost(r.Host, s.Host, s.Port) {
		http.Error(w, "invalid Host", http.StatusBadRequest)
		return
	}
	w.Header().Set("X-Markport-Instance", s.instance)
	if r.URL.Path == restart.BrowserPath {
		s.restartServer(w, r)
		return
	}
	if r.URL.Path == "/api/render" {
		if r.Method != http.MethodPost {
			w.Header().Set("Allow", "POST")
			http.Error(w, "method not allowed", http.StatusMethodNotAllowed)
			return
		}
		s.render(w, r)
		return
	}
	if r.Method != http.MethodGet && !(r.Method == http.MethodHead && r.URL.Path == "/api/file") {
		allow := "GET"
		if r.URL.Path == "/api/file" {
			allow = "GET, HEAD"
		}
		w.Header().Set("Allow", allow)
		http.Error(w, "method not allowed", http.StatusMethodNotAllowed)
		return
	}
	switch r.URL.Path {
	case "/api/instance":
		w.Header().Set("Cache-Control", "no-store")
		jsonReply(w, http.StatusOK, s.instanceInfo(r.Context(), r.URL.Query().Get("branch") == "1"))
	case "/api/info":
		s.serverInfo(w, r)
	case "/api/config":
		rootID := sha256.Sum256([]byte(s.Files.Path))
		w.Header().Set("Cache-Control", "no-store")
		jsonReply(w, http.StatusOK, struct {
			UI       *config.UI `json:"ui,omitempty"`
			Title    string     `json:"title"`
			RootID   string     `json:"rootId"`
			RootPath string     `json:"rootPath"`
			Branch   string     `json:"branch"`
		}{s.UI, s.Title, hex.EncodeToString(rootID[:]), s.Files.Path, gitdiff.Branch(r.Context(), s.Files.Path)})
	case "/api/tree":
		s.tree(w, r)
	case "/api/search-index":
		s.refreshWorktrees(r.Context())
		s.searchIndex(w, r)
	case "/api/content-search":
		s.refreshWorktrees(r.Context())
		s.contentSearch(w, r)
	case "/api/events":
		s.events(w, r)
	case "/api/file":
		s.file(w, r)
	case "/api/asset":
		s.asset(w, r)
	case "/api/download":
		s.download(w, r)
	case "/api/pdf":
		s.pdf(w, r)
	case "/api/git/changes":
		s.refreshWorktrees(r.Context())
		s.gitChanges(w, r)
	case "/api/git/diff":
		s.gitDiff(w, r)
	case "/api/git/history":
		s.refreshWorktrees(r.Context())
		s.gitHistory(w, r)
	case "/api/git/file-history":
		s.gitFileHistory(w, r)
	case "/api/git/file-diff":
		s.gitFileDiff(w, r)
	case "/api/git/file-at":
		s.gitFileAt(w, r)
	case "/api/git/blame":
		s.gitBlame(w, r)
	case "/api/git/commit":
		s.refreshWorktrees(r.Context())
		s.gitCommit(w, r)
	case "/api/git/commit-diff":
		s.gitCommitDiff(w, r)
	case "/":
		w.Header().Set("Cache-Control", "no-cache")
		s.static.ServeHTTP(w, r)
	default:
		if strings.HasPrefix(r.URL.Path, "/api/preview/") || strings.HasPrefix(r.URL.Path, "/api/interactive/") {
			s.preview(w, r)
		} else if strings.HasPrefix(r.URL.Path, "/assets/") {
			s.static.ServeHTTP(assetCacheWriter{w}, r)
		} else {
			http.NotFound(w, r)
		}
	}
}

func (s *Server) render(w http.ResponseWriter, r *http.Request) {
	mediaType, _, err := mime.ParseMediaType(r.Header.Get("Content-Type"))
	if err != nil || mediaType != "application/json" {
		jsonReply(w, http.StatusUnsupportedMediaType, map[string]string{"error": "unsupported_media_type", "message": "Content-Type must be application/json"})
		return
	}
	decoder := json.NewDecoder(http.MaxBytesReader(w, r.Body, maxRenderRequestSize))
	decoder.DisallowUnknownFields()
	var input struct {
		Markdown *string `json:"markdown"`
	}
	if err := decoder.Decode(&input); err != nil {
		renderInputError(w, err)
		return
	}
	var extra any
	if err := decoder.Decode(&extra); err != io.EOF {
		if err == nil {
			err = errors.New("only one JSON object is allowed")
		}
		renderInputError(w, err)
		return
	}
	if input.Markdown == nil {
		jsonReply(w, http.StatusBadRequest, map[string]string{"error": "invalid_input", "message": "markdown is required"})
		return
	}
	if len(*input.Markdown) > maxPastedMarkdownSize {
		jsonReply(w, http.StatusRequestEntityTooLarge, map[string]string{"error": "too_large", "message": "Markdown exceeds the 1 MiB limit"})
		return
	}
	output, err := render.PastedMarkdown(*input.Markdown)
	if err != nil {
		jsonReply(w, http.StatusInternalServerError, map[string]string{"error": "render_failed", "message": "Cannot render Markdown"})
		return
	}
	jsonReply(w, http.StatusOK, map[string]string{"html": output})
}

func renderInputError(w http.ResponseWriter, err error) {
	var tooLarge *http.MaxBytesError
	if errors.As(err, &tooLarge) {
		jsonReply(w, http.StatusRequestEntityTooLarge, map[string]string{"error": "too_large", "message": "Request body is too large"})
		return
	}
	jsonReply(w, http.StatusBadRequest, map[string]string{"error": "invalid_input", "message": "Invalid JSON request"})
}

func validHost(raw, bindHost string, port int) bool {
	if raw == "" || strings.ContainsAny(raw, " \t\r\n/@\\") {
		return false
	}
	host, p, err := net.SplitHostPort(raw)
	if err != nil {
		if strings.Contains(raw, ":") {
			return false
		}
		host, p = raw, "80"
	}
	n, err := strconv.Atoi(p)
	if err != nil || n != port || p == "" {
		return false
	}
	if strings.EqualFold(host, "localhost") {
		return bindHost == "127.0.0.1" || bindHost == "0.0.0.0"
	}
	addr, err := netip.ParseAddr(host)
	if err != nil || !addr.Is4() {
		return false
	}
	return bindHost == "0.0.0.0" || addr.String() == bindHost
}

func jsonReply(w http.ResponseWriter, status int, v any) {
	w.Header().Set("Content-Type", "application/json; charset=utf-8")
	w.WriteHeader(status)
	enc := json.NewEncoder(w)
	enc.SetEscapeHTML(false)
	_ = enc.Encode(v)
}
func apiError(w http.ResponseWriter, err error) {
	status, code := http.StatusForbidden, "unreadable"
	switch {
	case errors.Is(err, fs.ErrNotExist):
		status, code = 404, "not_found"
	case errors.Is(err, files.ErrQuery):
		status, code = 400, "invalid_query"
	case errors.Is(err, files.ErrPath):
		status, code = 400, "invalid_path"
	case errors.Is(err, files.ErrBinary):
		status, code = 415, "binary"
	case errors.Is(err, files.ErrTooLarge):
		status, code = 413, "too_large"
	case errors.Is(err, files.ErrType):
		status, code = 403, "not_regular"
	}
	jsonReply(w, status, map[string]string{"error": code, "message": err.Error()})
}
func (s *Server) queryPath(r *http.Request) (string, error) {
	values, ok := r.URL.Query()["path"]
	if !ok || len(values) != 1 {
		return "", files.ErrPath
	}
	if err := s.validateFilePath(r.Context(), values[0]); err != nil {
		return "", err
	}
	return values[0], nil
}

func gitError(w http.ResponseWriter, err error) {
	if errors.Is(err, gitdiff.ErrCommitNotFound) {
		jsonReply(w, http.StatusNotFound, map[string]string{"error": "not_found", "message": err.Error()})
		return
	}
	if errors.Is(err, gitdiff.ErrNoChange) {
		jsonReply(w, http.StatusNotFound, map[string]string{"error": "no_change", "message": err.Error()})
		return
	}
	if errors.Is(err, gitdiff.ErrUnavailable) {
		jsonReply(w, http.StatusServiceUnavailable, map[string]string{"error": "git_unavailable", "message": err.Error()})
		return
	}
	if errors.Is(err, gitdiff.ErrTooLarge) {
		apiError(w, files.ErrTooLarge)
		return
	}
	if errors.Is(err, files.ErrPath) || errors.Is(err, files.ErrType) || errors.Is(err, files.ErrBinary) || errors.Is(err, files.ErrTooLarge) || errors.Is(err, fs.ErrNotExist) {
		apiError(w, err)
		return
	}
	status := http.StatusServiceUnavailable
	if errors.Is(err, context.DeadlineExceeded) {
		status = http.StatusGatewayTimeout
	}
	jsonReply(w, status, map[string]string{"error": "git_failure", "message": err.Error()})
}

func gitTag(value any) string {
	data, _ := json.Marshal(value)
	return fmt.Sprintf("\"%x\"", sha256.Sum256(data))
}

func gitReply(w http.ResponseWriter, r *http.Request, value any) {
	tag := gitTag(value)
	w.Header().Set("ETag", tag)
	if r.Header.Get("If-None-Match") == tag {
		w.WriteHeader(http.StatusNotModified)
		return
	}
	jsonReply(w, http.StatusOK, value)
}

func (s *Server) gitChanges(w http.ResponseWriter, r *http.Request) {
	listing, err := gitdiff.ListAt(r.Context(), s.Files, r.URL.Query().Get("base"))
	if err != nil {
		gitError(w, err)
		return
	}
	if listing.Available {
		s.ensureGitWatch(r.Context())
	}
	gitReply(w, r, listing)
}

func (s *Server) gitDiff(w http.ResponseWriter, r *http.Request) {
	name, err := s.queryPath(r)
	if err != nil {
		apiError(w, err)
		return
	}
	diff, err := gitdiff.FileAt(r.Context(), s.Files, r.URL.Query().Get("base"), name)
	if err != nil {
		gitError(w, err)
		return
	}
	gitReply(w, r, diff)
}

func (s *Server) gitHistory(w http.ResponseWriter, r *http.Request) {
	offset := 0
	if value := r.URL.Query().Get("offset"); value != "" {
		parsed, err := strconv.Atoi(value)
		if err != nil || parsed < 0 || parsed > 100000 {
			jsonReply(w, http.StatusBadRequest, map[string]string{"error": "invalid_offset"})
			return
		}
		offset = parsed
	}
	page, err := gitdiff.History(r.Context(), s.Files, r.URL.Query().Get("head"), offset)
	if err != nil {
		gitError(w, err)
		return
	}
	if page.Available {
		s.ensureGitWatch(r.Context())
	}
	gitReply(w, r, page)
}

func (s *Server) gitFileHistory(w http.ResponseWriter, r *http.Request) {
	name, err := s.queryPath(r)
	if err != nil {
		apiError(w, err)
		return
	}
	offset := 0
	if value := r.URL.Query().Get("offset"); value != "" {
		offset, err = strconv.Atoi(value)
		if err != nil || offset < 0 || offset > 100000 {
			jsonReply(w, http.StatusBadRequest, map[string]string{"error": "invalid_offset"})
			return
		}
	}
	page, err := gitdiff.FileHistory(r.Context(), s.Files, name, r.URL.Query().Get("head"), offset)
	if err != nil {
		gitError(w, err)
		return
	}
	gitReply(w, r, page)
}

func (s *Server) gitFileDiff(w http.ResponseWriter, r *http.Request) {
	name, err := s.queryPath(r)
	if err != nil {
		apiError(w, err)
		return
	}
	diff, err := gitdiff.FileCommitDiff(r.Context(), s.Files, r.URL.Query().Get("id"), name)
	if err != nil {
		gitError(w, err)
		return
	}
	gitReply(w, r, diff)
}

func (s *Server) gitFileAt(w http.ResponseWriter, r *http.Request) {
	name, err := s.queryPath(r)
	if err != nil {
		apiError(w, err)
		return
	}
	file, err := gitdiff.FileAtCommit(r.Context(), s.Files, r.URL.Query().Get("id"), name)
	if err != nil {
		gitError(w, err)
		return
	}
	output := ""
	if file.Kind == "text" {
		ext := strings.ToLower(path.Ext(name))
		if r.URL.Query().Get("preview") == "1" && (ext == ".md" || ext == ".markdown") {
			output, err = render.Markdown(name, file.Content)
			if err != nil {
				apiError(w, err)
				return
			}
		} else {
			output = render.Code(name, file.Content)
		}
	}
	gitReply(w, r, struct {
		gitdiff.FileRevision
		HTML string `json:"html"`
	}{file, output})
}

func (s *Server) gitBlame(w http.ResponseWriter, r *http.Request) {
	name, err := s.queryPath(r)
	if err != nil {
		apiError(w, err)
		return
	}
	blame, err := gitdiff.Blame(r.Context(), s.Files, name)
	if err != nil {
		gitError(w, err)
		return
	}
	lines := make([]string, len(blame.Lines))
	for i, line := range blame.Lines {
		lines[i] = line.Content
	}
	gitReply(w, r, struct {
		gitdiff.BlameResult
		HTML string `json:"html"`
	}{blame, render.Code(name, strings.Join(lines, "\n"))})
}

func (s *Server) gitCommit(w http.ResponseWriter, r *http.Request) {
	detail, err := gitdiff.CommitInfo(r.Context(), s.Files, r.URL.Query().Get("id"))
	if err != nil {
		gitError(w, err)
		return
	}
	gitReply(w, r, detail)
}

func (s *Server) gitCommitDiff(w http.ResponseWriter, r *http.Request) {
	name, err := s.queryPath(r)
	if err != nil {
		apiError(w, err)
		return
	}
	diff, err := gitdiff.CommitFile(r.Context(), s.Files, r.URL.Query().Get("id"), name)
	if err != nil {
		gitError(w, err)
		return
	}
	gitReply(w, r, diff)
}
func (s *Server) searchIndex(w http.ResponseWriter, r *http.Request) {
	force := r.URL.Query().Get("refresh") == "1" || r.Header.Get("Cache-Control") == "no-cache"
	paths, ignored, tag, err := s.cachedSearchPaths(r.Context(), force)
	if err != nil {
		apiError(w, err)
		return
	}
	w.Header().Set("ETag", tag)
	if r.Header.Get("If-None-Match") == tag {
		w.WriteHeader(http.StatusNotModified)
		return
	}
	jsonReply(w, http.StatusOK, struct {
		Paths   []string `json:"paths"`
		Ignored []string `json:"ignored"`
	}{Paths: paths, Ignored: ignored})
}

// A short cache bounds full-tree walks during search; a forced refresh bypasses
// it. Concurrent requests share the same walk, including forced requests.
// Ignored names come from one batched Git call; failures leave the list empty.
func (s *Server) cachedSearchPaths(ctx context.Context, force bool) ([]string, []string, string, error) {
	for {
		s.searchMu.Lock()
		if !force && s.searchPaths != nil && time.Now().Before(s.searchExpires) && s.searchWorktrees == s.Files.WorktreeKey() {
			paths, ignored, tag := s.searchPaths, s.searchIgnored, s.searchTag
			s.searchMu.Unlock()
			return paths, ignored, tag, nil
		}
		if flight := s.searchFlight; flight != nil {
			worktrees := s.searchWorktrees
			s.searchMu.Unlock()
			select {
			case <-ctx.Done():
				return nil, nil, "", ctx.Err()
			case <-flight:
			}
			s.searchMu.Lock()
			paths, ignored, tag, err := s.searchPaths, s.searchIgnored, s.searchTag, s.searchErr
			s.searchMu.Unlock()
			if worktrees != s.Files.WorktreeKey() {
				continue
			}
			return paths, ignored, tag, err
		}
		flight := make(chan struct{})
		s.searchFlight = flight
		generation := s.searchGeneration
		s.searchWorktrees = s.Files.WorktreeKey()
		s.searchMu.Unlock()
		walkCtx, cancel := context.WithTimeout(context.Background(), 30*time.Second)
		paths, err := s.Files.FilePaths(walkCtx)
		ignored := []string{}
		if err == nil {
			if found, ignoreErr := gitdiff.Ignored(walkCtx, s.Files, paths); ignoreErr == nil && found != nil {
				ignored = found
			}
		}
		cancel()
		tag := ""
		if err == nil {
			tag = searchPathsTag(paths, ignored)
		}
		s.searchMu.Lock()
		if s.searchWorktrees != s.Files.WorktreeKey() {
			// Wake waiters and repeat a walk that crossed a worktree change.
			s.searchFlight = nil
			close(flight)
			s.searchMu.Unlock()
			continue
		}
		if err == nil {
			s.searchTag = tag
			s.searchPaths = paths
			s.searchIgnored = ignored
			if generation == s.searchGeneration {
				s.searchExpires = time.Now().Add(5 * time.Second)
			} else {
				s.searchExpires = time.Time{}
			}
		}
		s.searchErr = err
		s.searchFlight = nil
		close(flight)
		s.searchMu.Unlock()
		return paths, ignored, tag, err
	}
}

func (s *Server) tree(w http.ResponseWriter, r *http.Request) {
	paths := r.URL.Query()["path"]
	if len(paths) > 1 {
		apiError(w, files.ErrPath)
		return
	}
	dir := r.URL.Query().Get("path")
	if dir != "" {
		if _, err := files.Parts(dir); err != nil {
			apiError(w, err)
			return
		}
	}
	offset := 0
	if values, ok := r.URL.Query()["offset"]; ok {
		if len(values) != 1 {
			apiError(w, files.ErrPath)
			return
		}
		var err error
		offset, err = strconv.Atoi(values[0])
		if err != nil {
			apiError(w, files.ErrPath)
			return
		}
	}
	focus := r.URL.Query().Get("focus")
	if len(r.URL.Query()["focus"]) > 1 {
		apiError(w, files.ErrPath)
		return
	}
	// The browser revalidates the root before its expanded folders. Avoid a
	// Git process per expanded folder on every background refresh.
	if dir == "" || r.Header.Get("If-None-Match") == "" || s.Files.HasGitFileAncestor(dir+"/") {
		s.refreshWorktrees(r.Context())
	}
	info, err := s.Files.DirectoryVersion(dir)
	if err != nil {
		apiError(w, err)
		return
	}
	version := fileVersion(info, false)
	// A file created inside a hidden container can make it visible without
	// changing this directory's mtime. Compare the filtered listing instead.
	var page files.Page
	if s.Files.HasWorktreeBelow(dir) {
		page, err = s.Files.List(r.Context(), dir, offset, focus)
		if err != nil {
			apiError(w, err)
			return
		}
		version = `W/"tree-` + page.Revision + `"`
	}
	s.searchMu.Lock()
	if s.searchDirectoryTags == nil {
		s.searchDirectoryTags = make(map[string]string)
	}
	if s.searchDirectoryTags[dir] != version {
		s.searchExpires = time.Time{}
		s.searchGeneration++
		s.searchDirectoryTags[dir] = version
	}
	s.searchMu.Unlock()
	w.Header().Set("ETag", version)
	if focus == "" && offset == 0 && r.Header.Get("If-None-Match") == version {
		w.WriteHeader(http.StatusNotModified)
		return
	}
	if page.Revision == "" {
		page, err = s.Files.List(r.Context(), dir, offset, focus)
		if err != nil {
			apiError(w, err)
			return
		}
	}
	jsonReply(w, 200, page)
}
func (s *Server) file(w http.ResponseWriter, r *http.Request) {
	name, err := s.queryPath(r)
	if err != nil {
		apiError(w, err)
		return
	}
	if r.Method == http.MethodHead {
		f, err := s.Files.Open(name)
		if err != nil {
			apiError(w, err)
			return
		}
		defer f.Close()
		info, err := f.Stat()
		if err != nil {
			apiError(w, err)
			return
		}
		if !info.Mode().IsRegular() {
			apiError(w, files.ErrType)
			return
		}
		w.Header().Set("Cache-Control", "no-store")
		w.WriteHeader(http.StatusOK)
		return
	}
	if strings.EqualFold(path.Ext(name), ".pdf") {
		f, info, err := s.openPDF(name)
		if err != nil {
			pdfError(w, err)
			return
		}
		_ = f.Close()
		version := fileVersion(info, false)
		w.Header().Set("ETag", version)
		if r.Header.Get("If-None-Match") == version {
			w.WriteHeader(http.StatusNotModified)
			return
		}
		previewURL := "/api/pdf?path=" + url.QueryEscape(name) + "&v=" + strconv.FormatInt(info.ModTime().UnixNano(), 10) + "-" + strconv.FormatInt(info.Size(), 10)
		jsonReply(w, http.StatusOK, map[string]string{"path": name, "type": "pdf", "previewUrl": previewURL})
		return
	}
	if _, ok := imageContentType(name); ok {
		f, err := s.Files.Open(name)
		if err != nil {
			apiError(w, err)
			return
		}
		info, err := f.Stat()
		_ = f.Close()
		if err != nil {
			apiError(w, err)
			return
		}
		if !info.Mode().IsRegular() {
			apiError(w, files.ErrType)
			return
		}
		if info.Size() > maxAssetSize {
			apiError(w, fmt.Errorf("%w: 32 MiB limit (actual %.1f MiB)", files.ErrTooLarge, float64(info.Size())/(1<<20)))
			return
		}
		version := fileVersion(info, false)
		w.Header().Set("ETag", version)
		if r.Header.Get("If-None-Match") == version {
			w.WriteHeader(http.StatusNotModified)
			return
		}
		assetURL := "/api/asset?path=" + url.QueryEscape(name) + "&v=" + strconv.FormatInt(info.ModTime().UnixNano(), 10) + "-" + strconv.FormatInt(info.Size(), 10)
		jsonReply(w, 200, map[string]string{"path": name, "type": "image", "assetUrl": assetURL})
		return
	}
	f, err := s.Files.Open(name)
	if err != nil {
		apiError(w, err)
		return
	}
	info, err := f.Stat()
	defer f.Close()
	if err != nil {
		apiError(w, err)
		return
	}
	if info.Size() > files.MaxTextSize {
		apiError(w, fmt.Errorf("%w: 10 MiB limit (actual %.1f MiB)", files.ErrTooLarge, float64(info.Size())/(1<<20)))
		return
	}
	source := r.URL.Query().Get("source") == "1"
	version := fileVersion(info, source)
	w.Header().Set("ETag", version)
	if r.Header.Get("If-None-Match") == version {
		w.WriteHeader(http.StatusNotModified)
		return
	}
	content, err := s.Files.ReadTextFrom(f, info)
	if err != nil {
		apiError(w, err)
		return
	}
	ext := strings.ToLower(path.Ext(name))
	markdown := ext == ".md" || ext == ".markdown"
	htmlFile := ext == ".html" || ext == ".htm"
	if htmlFile && !source {
		previewURL := "/api/preview/" + escapedPath(name) + "?v=" + strconv.FormatInt(info.ModTime().UnixNano(), 10) + "-" + strconv.FormatInt(info.Size(), 10)
		jsonReply(w, 200, map[string]string{"path": name, "type": "html", "previewUrl": previewURL})
		return
	}
	kind, output := "code", ""
	if source {
		if markdown {
			kind = "markdown"
		} else if htmlFile {
			kind = "html"
		}
		output = render.Code(name, content)
	} else if markdown {
		kind = "markdown"
		output, err = render.Markdown(name, content)
		if err != nil {
			apiError(w, err)
			return
		}
	} else {
		output = render.Code(name, content)
	}
	jsonReply(w, 200, map[string]string{"path": name, "type": kind, "html": output})
}

func escapedPath(name string) string {
	parts := strings.Split(name, "/")
	for i, part := range parts {
		parts[i] = url.PathEscape(part)
	}
	return strings.Join(parts, "/")
}

func fileVersion(info fs.FileInfo, source bool) string {
	return fmt.Sprintf("W/\"%d-%d-%t\"", info.ModTime().UnixNano(), info.Size(), source)
}
func (s *Server) asset(w http.ResponseWriter, r *http.Request) {
	name, err := s.queryPath(r)
	if err != nil {
		apiError(w, err)
		return
	}
	typeName, ok := imageContentType(name)
	if !ok {
		jsonReply(w, 415, map[string]string{"error": "unsupported_asset"})
		return
	}
	s.serveImage(w, name, typeName)
}

func (s *Server) download(w http.ResponseWriter, r *http.Request) {
	name, err := s.queryPath(r)
	if err != nil {
		apiError(w, err)
		return
	}
	f, err := s.Files.Open(name)
	if err != nil {
		apiError(w, err)
		return
	}
	defer f.Close()
	info, err := f.Stat()
	if err != nil {
		apiError(w, err)
		return
	}
	if !info.Mode().IsRegular() {
		apiError(w, files.ErrType)
		return
	}
	w.Header().Set("Cache-Control", "no-store")
	w.Header().Set("Content-Type", "application/octet-stream")
	w.Header().Set("Content-Disposition", mime.FormatMediaType("attachment", map[string]string{"filename": path.Base(name)}))
	http.ServeContent(w, r, path.Base(name), info.ModTime(), f)
}

func (s *Server) openPDF(name string) (*os.File, fs.FileInfo, error) {
	f, err := s.Files.Open(name)
	if err != nil {
		return nil, nil, err
	}
	info, err := f.Stat()
	if err != nil {
		_ = f.Close()
		return nil, nil, err
	}
	if !info.Mode().IsRegular() {
		_ = f.Close()
		return nil, nil, files.ErrType
	}
	var header [5]byte
	if _, err := f.ReadAt(header[:], 0); err != nil || string(header[:]) != "%PDF-" {
		_ = f.Close()
		return nil, nil, errInvalidPDF
	}
	return f, info, nil
}

var errInvalidPDF = errors.New("invalid PDF header")

func pdfError(w http.ResponseWriter, err error) {
	if errors.Is(err, errInvalidPDF) {
		jsonReply(w, http.StatusUnsupportedMediaType, map[string]string{"error": "invalid_pdf", "message": err.Error()})
		return
	}
	apiError(w, err)
}

func (s *Server) pdf(w http.ResponseWriter, r *http.Request) {
	name, err := s.queryPath(r)
	if err != nil {
		apiError(w, err)
		return
	}
	if !strings.EqualFold(path.Ext(name), ".pdf") {
		jsonReply(w, http.StatusUnsupportedMediaType, map[string]string{"error": "unsupported_asset"})
		return
	}
	f, info, err := s.openPDF(name)
	if err != nil {
		pdfError(w, err)
		return
	}
	defer f.Close()
	w.Header().Set("Cache-Control", "no-store")
	w.Header().Set("Referrer-Policy", "no-referrer")
	w.Header().Set("Content-Type", "application/pdf")
	w.Header().Set("Content-Disposition", mime.FormatMediaType("inline", map[string]string{"filename": path.Base(name)}))
	http.ServeContent(w, r, path.Base(name), info.ModTime(), f)
}

func (s *Server) serveImage(w http.ResponseWriter, name, typeName string) {
	b, err := s.Files.Read(name, maxAssetSize)
	if err != nil {
		apiError(w, err)
		return
	}
	if typeName != "image/svg+xml" && http.DetectContentType(b) != typeName {
		jsonReply(w, 415, map[string]string{"error": "invalid_asset"})
		return
	}
	if typeName == "image/svg+xml" && !validSVG(b) {
		jsonReply(w, 415, map[string]string{"error": "invalid_asset"})
		return
	}
	w.Header().Set("Content-Type", typeName)
	if typeName == "image/svg+xml" {
		w.Header().Set("Content-Security-Policy", "default-src 'none'; script-src 'none'; sandbox")
	}
	w.WriteHeader(200)
	_, _ = w.Write(b)
}

func (s *Server) preview(w http.ResponseWriter, r *http.Request) {
	interactive := strings.HasPrefix(r.URL.Path, "/api/interactive/")
	name := strings.TrimPrefix(r.URL.Path, "/api/preview/")
	if interactive {
		var token string
		token, name, _ = strings.Cut(strings.TrimPrefix(r.URL.Path, "/api/interactive/"), "/")
		if token != s.instance {
			http.NotFound(w, r)
			return
		}
	}
	if err := s.validateFilePath(r.Context(), name); err != nil {
		apiError(w, err)
		return
	}
	w.Header().Set("Cache-Control", "no-store")
	w.Header().Set("Referrer-Policy", "no-referrer")
	if typeName, ok := imageContentType(name); ok {
		s.serveImage(w, name, typeName)
		return
	}
	ext := strings.ToLower(path.Ext(name))
	if ext != ".html" && ext != ".htm" && ext != ".css" && (!interactive || ext != ".js" && ext != ".mjs") {
		jsonReply(w, http.StatusUnsupportedMediaType, map[string]string{"error": "unsupported_asset"})
		return
	}
	content, err := s.Files.ReadText(name)
	if err != nil {
		apiError(w, err)
		return
	}
	if ext == ".css" {
		w.Header().Set("Content-Type", "text/css; charset=utf-8")
	} else if ext == ".js" || ext == ".mjs" {
		w.Header().Set("Content-Type", "text/javascript; charset=utf-8")
		w.Header().Set("Access-Control-Allow-Origin", "*")
	} else {
		w.Header().Set("Content-Type", "text/html; charset=utf-8")
		if interactive {
			w.Header().Set("Content-Security-Policy", "sandbox allow-scripts allow-modals; script-src 'unsafe-inline' http://"+r.Host+"/api/interactive/"+s.instance+"/; connect-src 'none'; worker-src 'none'; object-src 'none'; form-action 'none'; base-uri 'none'; frame-src 'none'")
			content = previewWithNavigationBridge(content)
		} else {
			w.Header().Set("Content-Security-Policy", "sandbox allow-same-origin; script-src 'none'; object-src 'none'; form-action 'none'")
		}
	}
	w.WriteHeader(http.StatusOK)
	_, _ = io.WriteString(w, content)
}

const previewNavigationBridge = `<script>(function(){window.addEventListener('click',function(event){
if(event.defaultPrevented||event.button!==0||event.metaKey||event.ctrlKey||event.shiftKey||event.altKey)return;
var target=event.target;if(!(target instanceof Element))return;
var link=target.closest('a[href]');if(!link)return;
var url=new URL(link.href);if(url.hash&&url.href.split('#')[0]===location.href.split('#')[0])return;
if(url.protocol==='http:'||url.protocol==='https:'){
event.preventDefault();parent.postMessage({markportPreviewLink:url.href},'*');
}
});})();</script>`

func previewWithNavigationBridge(content string) string {
	lower := strings.ToLower(content)
	if at := strings.LastIndex(lower, "</body>"); at >= 0 {
		return content[:at] + previewNavigationBridge + content[at:]
	}
	if at := strings.LastIndex(lower, "</html>"); at >= 0 {
		return content[:at] + previewNavigationBridge + content[at:]
	}
	return content + previewNavigationBridge
}

func validSVG(data []byte) bool {
	decoder := xml.NewDecoder(bytes.NewReader(data))
	seenRoot, depth := false, 0
	for {
		token, err := decoder.Token()
		if err == io.EOF {
			return seenRoot && depth == 0
		}
		if err != nil {
			return false
		}
		switch value := token.(type) {
		case xml.StartElement:
			if depth == 0 {
				if seenRoot || value.Name.Local != "svg" || value.Name.Space != "" && value.Name.Space != "http://www.w3.org/2000/svg" {
					return false
				}
				seenRoot = true
			}
			depth++
		case xml.EndElement:
			depth--
		case xml.CharData:
			if depth == 0 && len(bytes.TrimSpace(value)) > 0 {
				return false
			}
		}
	}
}

// Cache only successful asset responses; missing files must remain retryable.
type assetCacheWriter struct{ http.ResponseWriter }

func (w assetCacheWriter) WriteHeader(status int) {
	if status == http.StatusOK {
		w.Header().Set("Cache-Control", "public, max-age=31536000, immutable")
	}
	w.ResponseWriter.WriteHeader(status)
}
func (w assetCacheWriter) Write(data []byte) (int, error) { return w.ResponseWriter.Write(data) }

func searchPathsTag(paths, ignored []string) string {
	hash := sha256.New()
	for _, name := range paths {
		_, _ = io.WriteString(hash, name+"\x00")
	}
	_, _ = io.WriteString(hash, "\x01")
	for _, name := range ignored {
		_, _ = io.WriteString(hash, name+"\x00")
	}
	return `"` + hex.EncodeToString(hash.Sum(nil)) + `"`
}
