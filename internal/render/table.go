package render

import (
	"regexp"
	"strings"

	"github.com/yuin/goldmark/ast"
	"github.com/yuin/goldmark/extension"
	tableast "github.com/yuin/goldmark/extension/ast"
	"github.com/yuin/goldmark/parser"
	"github.com/yuin/goldmark/renderer"
	"github.com/yuin/goldmark/text"
	"github.com/yuin/goldmark/util"
)

// Capture paragraph segments before GFM discards table delimiters and spacing.
// Segments already exclude surrounding quote/list prefixes.
type tableSourceTransformer struct{}

func (tableSourceTransformer) Transform(node *ast.Paragraph, reader text.Reader, pc parser.Context) {
	parent := node.Parent()
	if parent == nil || node.Lines().Len() < 2 {
		return
	}
	lines := append([]text.Segment(nil), node.Lines().Sliced(0, node.Lines().Len())...)
	previous, next := node.PreviousSibling(), node.NextSibling()
	extension.NewTableParagraphTransformer().Transform(node, reader, pc)
	first := parent.FirstChild()
	if node.Parent() != nil {
		first = node.NextSibling()
	} else if previous != nil {
		first = previous.NextSibling()
	}
	for child := first; child != nil && child != next; child = child.NextSibling() {
		table, ok := child.(*tableast.Table)
		if !ok {
			continue
		}
		header := table.FirstChild()
		if header == nil || header.FirstChild() == nil || header.FirstChild().Lines().Len() == 0 {
			continue
		}
		start := header.FirstChild().Lines().At(0).Start
		for index, line := range lines {
			if start < line.Start || start >= line.Stop {
				continue
			}
			// Header + delimiter + each body row.
			end := index + table.ChildCount() + 1
			if end > len(lines) {
				break
			}
			var source strings.Builder
			for _, segment := range lines[index:end] {
				source.Write(segment.Value(reader.Source()))
			}
			table.SetAttributeString("data-table-source", source.String())
			break
		}
	}
}

var bareBreakTag = regexp.MustCompile(`(?i)^<br[ \t]*/?>$`)

type tableBreakRenderer struct{}

func (tableBreakRenderer) RegisterFuncs(r renderer.NodeRendererFuncRegisterer) {
	r.Register(ast.KindRawHTML, renderTableBreak)
}

func renderTableBreak(w util.BufWriter, source []byte, n ast.Node, entering bool) (ast.WalkStatus, error) {
	if !entering {
		return ast.WalkSkipChildren, nil
	}
	segments := n.(*ast.RawHTML).Segments
	if segments.Len() == 1 {
		segment := segments.At(0)
		if bareBreakTag.Match(segment.Value(source)) {
			for parent := n.Parent(); parent != nil; parent = parent.Parent() {
				if parent.Kind() == tableast.KindTableCell {
					_, err := w.WriteString("<br>")
					return ast.WalkSkipChildren, err
				}
			}
		}
	}
	// Preserve Goldmark's safe default for all other inline HTML.
	_, err := w.WriteString("<!-- raw HTML omitted -->")
	return ast.WalkSkipChildren, err
}
