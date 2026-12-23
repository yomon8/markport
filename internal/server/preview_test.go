package server

import "testing"

func TestPreviewWithBridge(t *testing.T) {
	for _, tc := range []struct {
		name, prefix, rest string
	}{
		{"explicit head", "\uFEFF<!-- <head> 日本語 -->\n<!DOCTYPE html><HTML lang=ja><HEAD title='>'>", "<script>localStorage.clear()</script></HEAD></HTML>"},
		{"implicit head", "<!doctype html>\n<html>", "<script src='app.js'></script>"},
		{"fragment", "", "<button onclick='run()'>Run</button>"},
		{"body", "<!doctype html>", "<body onload='run()'>Hello</body>"},
	} {
		t.Run(tc.name, func(t *testing.T) {
			got := previewWithBridge(tc.prefix + tc.rest)
			if got != tc.prefix+"<script>"+previewScript+"</script>"+tc.rest {
				t.Errorf("preview script misplaced or markup changed")
			}
		})
	}
}
