import { Tokenizer, type TokenHandler, parseFragment, serialize } from "parse5";
import { checkAttributes, prepareInteractions } from "./interactive";
import { withDiagramViewer } from "./diagram";

const tags = new Set(
  "h1 h2 h3 h4 h5 h6 p br hr ul ol li dl dt dd strong em b i s kbd samp sub sup blockquote pre code table caption thead tbody tfoot tr th td section div span details summary button dialog".split(
    " ",
  ),
);

// Check the tokens too: the fragment parser can silently discard body/html
// tags (including event handlers) or misnested elements during error recovery.
export function validateHtml(html: string): string | null {
  const reject = () => {
    throw new Error("UNSAFE_HTML");
  };
  const tag: TokenHandler["onStartTag"] = (token) => {
    if (!tags.has(token.tagName)) reject();
    checkAttributes(token.tagName, token.attrs);
  };
  try {
    const ignore = () => {};
    new Tokenizer(
      {},
      {
        onStartTag: tag,
        onEndTag: tag,
        onComment: reject,
        onDoctype: reject,
        onNullCharacter: reject,
        onParseError: reject,
        onCharacter: ignore,
        onWhitespaceCharacter: ignore,
        onEof: ignore,
      },
    ).write(html, true);
    const fragment = parseFragment(html, { onParseError: reject });
    if (!fragment.childNodes.some((node) => "tagName" in node)) return null;
    const { styles, diagrams } = prepareInteractions(fragment.childNodes);
    const content = styles + serialize(fragment);
    return diagrams ? withDiagramViewer(content) : content;
  } catch {
    return null;
  }
}
