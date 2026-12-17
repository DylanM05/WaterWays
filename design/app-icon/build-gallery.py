"""Builds gallery.html from the concept folders (each SVG embedded as a data URI so gradient ids don't clash)."""
import base64, pathlib, re, html, sys

root = pathlib.Path(sys.argv[1]) if len(sys.argv) > 1 else pathlib.Path(__file__).parent
authors = [("claude", "Claude Opus"), ("fable", "Claude Fable 5.2"), ("astra", "GPT 6.2 Astra"), ("neon", "Gemini 4 Neon")]

def notes(folder):
    path = folder / "notes.md"
    lines = path.read_text().splitlines() if path.exists() else []
    found = {}
    for line in lines:
        m = re.match(r"\s*[-*]?\s*\**(\d)[.)]?\**\s*[.):—-]?\s*(.*)", line)
        if m and m.group(1) in "123" and m.group(1) not in found:
            found[m.group(1)] = m.group(2).strip()
    return found

rows = []
for key, label in authors:
    folder = root / key
    if not folder.exists():
        continue
    n = notes(folder)
    cards = []
    for i in "123":
        svg = folder / f"{i}.svg"
        if not svg.exists():
            continue
        uri = "data:image/svg+xml;base64," + base64.b64encode(svg.read_bytes()).decode()
        text = html.escape(re.sub(r"^(svg\s*[—:-]\s*)", "", re.sub(r"\*\*", "", n.get(i, ""))))
        cards.append(f"""
        <figure>
          <div class="icons">
            <img class="big" src="{uri}" alt="">
            <div class="smalls"><img class="s60" src="{uri}" alt=""><img class="s40" src="{uri}" alt=""></div>
          </div>
          <figcaption><b>{key.title()} {i}</b> {text}</figcaption>
        </figure>""")
    rows.append(f"<section><h2>{label}</h2><div class=\"grid\">{''.join(cards)}</div></section>")

page = f"""<!doctype html><html><head><meta charset="utf-8"><style>
h2 {{ font-size: 15px; margin: 18px 0 10px; color: var(--muted-foreground); font-weight: 600; }}
.grid {{ display: grid; grid-template-columns: repeat(auto-fill, minmax(200px, 1fr)); gap: 14px; }}
figure {{ margin: 0; }}
.icons {{ display: flex; align-items: flex-end; gap: 10px; }}
img {{ display: block; border-radius: 22.37%; box-shadow: 0 1px 3px rgba(0,0,0,.25); }}
.big {{ width: 140px; height: 140px; }}
.smalls {{ display: flex; flex-direction: column; gap: 10px; align-items: center; }}
.s60 {{ width: 60px; height: 60px; }} .s40 {{ width: 40px; height: 40px; }}
figcaption {{ font-size: 12.5px; line-height: 1.4; margin-top: 8px; }}
</style></head><body>{''.join(rows)}</body></html>"""
(root / "gallery.html").write_text(page)
print("wrote", root / "gallery.html")
