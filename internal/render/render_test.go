package render

import (
	"strings"
	"testing"
)

func TestMarkdown(t *testing.T) {
	input := "# Hello World\n\n| a | b |\n|---|---|\n| 1 | 2 |\n\n- [x] done\n\n[local](../other.md#part) [external](https://example.com) ![image](image.png) [bad](javascript:alert(1))\n\n<script>alert(1)</script>\n\n```mermaid\ngraph TD; A-->B\n```\n\n```python\nprint('ok')\n```\n"
	out, err := Markdown("docs/readme.md", input)
	if err != nil {
		t.Fatal(err)
	}
	for _, want := range []string{"<table data-table-source=", "checkbox", "id=\"hello-world\"", "/?path=other.md#part", "/api/asset?path=docs%2Fimage.png", "https://example.com", "data-mermaid=\"true\"", "graph TD; A--&gt;B", "print"} {
		if !strings.Contains(out, want) {
			t.Errorf("missing %q in %s", want, out)
		}
	}
	for _, bad := range []string{"<script>", "javascript:alert"} {
		if strings.Contains(out, bad) {
			t.Errorf("unsafe %q in %s", bad, out)
		}
	}
}

func TestPastedMarkdown(t *testing.T) {
	out, err := PastedMarkdown("# Preview\n\n[local](docs/a.md) ![image](image.png) [jump](#preview) [web](https://example.com)\n\n<script>alert(1)</script>\n")
	if err != nil {
		t.Fatal(err)
	}
	for _, want := range []string{`id="preview"`, "local", "image", `href="#preview"`, `href="https://example.com"`} {
		if !strings.Contains(out, want) {
			t.Errorf("missing %q in %s", want, out)
		}
	}
	for _, bad := range []string{"docs/a.md", "image.png", "/api/asset", "/?path=", "<script>"} {
		if strings.Contains(out, bad) {
			t.Errorf("unsafe pasted reference %q in %s", bad, out)
		}
	}
}

func TestMarkdownExplicitAnchor(t *testing.T) {
	source := "| 作業 | 手順 |\n| --- | --- |\n| Cognito | [Cognito の PITR](#cognito-pitr) |\n\n" +
		"<a id=\"cognito-pitr\"></a>\n## Cognito の PITR\n\n" +
		"Text before the anchor\r\n  <A ID = '復旧.手順_2:開始' > </A>  \r\nNext paragraph.\r\n"
	for _, render := range []struct {
		name string
		run  func(string) (string, error)
	}{
		{"file", func(source string) (string, error) { return Markdown("recovery.md", source) }},
		{"paste", PastedMarkdown},
	} {
		t.Run(render.name, func(t *testing.T) {
			out, err := render.run(source)
			if err != nil {
				t.Fatal(err)
			}
			for _, want := range []string{
				`<a href="#cognito-pitr">Cognito の PITR</a>`,
				`<div data-markdown-anchor="cognito-pitr"></div>` + "\n" + `<h2 id="cognito--pitr">`,
				`<div data-markdown-anchor="復旧.手順_2:開始"></div>` + "\n<p>Next paragraph.</p>",
			} {
				if !strings.Contains(out, want) {
					t.Errorf("missing %q in %s", want, out)
				}
			}
		})
	}
}

func TestMarkdownExplicitAnchorIgnoresOtherHTMLAndCode(t *testing.T) {
	for _, input := range []string{
		`<a id="x" href="https://example.com"></a>`,
		`<a id="x" onclick="alert(1)"></a>`,
		`<a name="x"></a>`,
		`<a id="x">Nonempty</a>`,
		`<a id=""></a>`,
		`<a id="not an id"></a>`,
		`<a id='x"'></a>`,
		`Inline <a id="x"></a>`,
		`<div id="x"></div>`,
		"<script>\n<a id=\"x\"></a>\n</script>",
		"<!--\n<a id=\"x\"></a>\n-->",
		"    <a id=\"x\"></a>",
		"```html\n<a id=\"x\"></a>\n```",
		"`<a id=\"x\"></a>`",
	} {
		out := mustMarkdown(t, input)
		if strings.Contains(out, "data-markdown-anchor") || strings.Contains(out, `<a id=`) || strings.Contains(out, "<script>") {
			t.Errorf("unexpected HTML for %q: %s", input, out)
		}
	}
}

func TestCodeEscapes(t *testing.T) {
	for _, name := range []string{"file.unknown", "file.py"} {
		out := Code(name, "<script>alert(1)</script>")
		if strings.Contains(out, "<script>") {
			t.Fatalf("raw script in %s: %s", name, out)
		}
	}
}

func TestHighlightIsHTMLFragment(t *testing.T) {
	for _, out := range []string{Code("sample.py", "print('hello')\n"), mustMarkdown(t, "```python\nprint('hello')\n```\n")} {
		for _, forbidden := range []string{"<html", "<style", "<body"} {
			if strings.Contains(out, forbidden) {
				t.Fatalf("highlight contains %s: %s", forbidden, out)
			}
		}
		if !strings.Contains(out, `class="chroma"`) {
			t.Fatalf("missing Chroma classes: %s", out)
		}
	}
	if !strings.Contains(Code("sample.py", "a = 1\nb = 2\n"), `id="L2"`) {
		t.Fatal("code line numbers are not linkable")
	}
}

func TestGFMTableAlignment(t *testing.T) {
	out := mustMarkdown(t, "| Left | Right |\n|:---|---:|\n| a | 12 |\n")
	for _, want := range []string{`style="text-align:left"`, `style="text-align:right"`} {
		if !strings.Contains(out, want) {
			t.Fatalf("table alignment %s missing: %s", want, out)
		}
	}
}

func TestGFMTableCellLineBreaks(t *testing.T) {
	input := "| Head<br>er | Other |\n| --- | --- |\n" +
		"| **一行目<br />二行目**<BR/>三行目<br \t>四行目 | Another cell |\n" +
		"| Before<br class=\"example\">after | Before<span>text</span></br>after |\n" +
		"| `<br />` | \\<br /> &lt;br /&gt; |\n\n" +
		"Outside<br />the table.\n"
	for _, render := range []struct {
		name string
		run  func(string) (string, error)
	}{
		{"file", func(source string) (string, error) { return Markdown("table.md", source) }},
		{"paste", PastedMarkdown},
	} {
		t.Run(render.name, func(t *testing.T) {
			out, err := render.run(input)
			if err != nil {
				t.Fatal(err)
			}
			for _, want := range []string{
				"<th>Head<br>er</th>",
				"<td><strong>一行目<br>二行目</strong><br>三行目<br>四行目</td>",
				"<td>Before<!-- raw HTML omitted -->after</td>",
				"<td>Before<!-- raw HTML omitted -->text<!-- raw HTML omitted --><!-- raw HTML omitted -->after</td>",
				"<td><code>&lt;br /&gt;</code></td>",
				"<td>&lt;br /&gt; &lt;br /&gt;</td>",
				"<p>Outside<!-- raw HTML omitted -->the table.</p>",
			} {
				if !strings.Contains(out, want) {
					t.Errorf("missing %q in %s", want, out)
				}
			}
		})
	}
}

func mustMarkdown(t *testing.T, input string) string {
	t.Helper()
	out, err := Markdown("sample.md", input)
	if err != nil {
		t.Fatal(err)
	}
	return out
}
