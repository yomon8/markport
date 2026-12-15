package server

import (
	"crypto/hmac"
	"crypto/rand"
	"crypto/sha256"
	"encoding/base64"
	"encoding/json"
	"errors"
	"net/http"
	"time"

	"github.com/markport/markport/internal/files"
	"github.com/markport/markport/internal/gitdiff"
)

type searchEvent struct {
	Type string `json:"type"`
	files.ContentSearch
	Cursor string `json:"cursor,omitempty"`
}

// Bind a stateless cursor to this server, the requested filters, and the
// visible worktrees. A paused search holds no file descriptors or workers.
var searchCursorKey = []byte(rand.Text())

func cursorMAC(scope string, data []byte) []byte {
	mac := hmac.New(sha256.New, searchCursorKey)
	mac.Write([]byte(scope))
	mac.Write([]byte{0})
	mac.Write(data)
	return mac.Sum(nil)
}

func encodeSearchCursor(scope string, cursor files.SearchCursor) string {
	data, _ := json.Marshal(cursor)
	return base64.RawURLEncoding.EncodeToString(append(cursorMAC(scope, data), data...))
}

func decodeSearchCursor(scope, token string) (files.SearchCursor, error) {
	var cursor files.SearchCursor
	if token == "" {
		return cursor, nil
	}
	raw, err := base64.RawURLEncoding.DecodeString(token)
	if err != nil || len(raw) <= sha256.Size || !hmac.Equal(raw[:sha256.Size], cursorMAC(scope, raw[sha256.Size:])) || json.Unmarshal(raw[sha256.Size:], &cursor) != nil {
		return cursor, errors.New("invalid search cursor")
	}
	return cursor, nil
}

func (s *Server) streamContentSearch(w http.ResponseWriter, r *http.Request, opts files.SearchOptions) {
	ctx := r.Context()
	params := r.URL.Query()
	token := params.Get("cursor")
	params.Del("cursor")
	worktrees := s.Files.WorktreeKey()
	scope := s.instance + "\x00" + params.Encode() + "\x00" + worktrees
	start, err := decodeSearchCursor(scope, token)
	if err != nil {
		jsonReply(w, http.StatusBadRequest, map[string]string{"error": "invalid_cursor"})
		return
	}
	check, err := gitdiff.NewIgnoreChecker(ctx, s.Files)
	if err != nil {
		if ctx.Err() == nil {
			gitError(w, err)
		}
		return
	}
	encoder := json.NewEncoder(w)
	controller := http.NewResponseController(w)
	write := func(event searchEvent) error {
		if err := encoder.Encode(event); err != nil {
			return err
		}
		return controller.Flush()
	}

	var last time.Time
	var progress files.ContentSearch
	sent := 0
	report := func(result files.ContentSearch) error {
		if s.Files.WorktreeKey() != worktrees {
			return files.ErrPath
		}
		progress = result
		progress.Matches = nil
		progress.Limit = ""
		if sent == len(result.Matches) && time.Since(last) < 200*time.Millisecond {
			return nil
		}
		if last.IsZero() {
			w.Header().Set("Content-Type", "application/x-ndjson; charset=utf-8")
			w.Header().Set("Cache-Control", "no-store")
			w.Header().Set("X-Accel-Buffering", "no")
		}
		last = time.Now()
		event := searchEvent{Type: "progress", ContentSearch: progress}
		if sent < len(result.Matches) {
			event.Type = "matches"
			event.Matches = result.Matches[sent:]
			sent = len(result.Matches)
		}
		return write(event)
	}
	next, err := s.Files.SearchPage(ctx, opts, params.Get("ignored") == "1", start, check, report)
	if ctx.Err() != nil {
		return
	}
	end := searchEvent{Type: "done", ContentSearch: progress}
	if err != nil {
		if last.IsZero() {
			apiError(w, err)
			return
		}
		end.Type = "error"
	} else if next.Path != "" {
		end.Type = "paused"
		end.Cursor = encodeSearchCursor(scope, next)
	}
	_ = write(end)
}
