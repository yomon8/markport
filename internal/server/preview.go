package server

import (
	_ "embed"
	"strings"

	"golang.org/x/net/html"
)

//go:embed preview.js
var previewScript string

// Install storage before page scripts run, keeping the doctype and explicit
// head in place. Use raw token lengths so the original markup stays intact.
func previewWithBridge(content string) string {
	offset := len(content) - len(strings.TrimPrefix(content, "\uFEFF"))
	tokens := html.NewTokenizer(strings.NewReader(content[offset:]))
scan:
	for {
		kind := tokens.Next()
		size := len(tokens.Raw())
		switch kind {
		case html.CommentToken, html.DoctypeToken:
		case html.TextToken:
			if strings.TrimSpace(string(tokens.Raw())) != "" {
				break scan
			}
		case html.StartTagToken:
			tag, _ := tokens.TagName()
			if string(tag) == "head" {
				offset += size
				break scan
			}
			if string(tag) != "html" {
				break scan
			}
		default:
			break scan
		}
		offset += size
	}
	return content[:offset] + "<script>" + previewScript + "</script>" + content[offset:]
}
