"""Remove authoring comments from published CSS and JavaScript.

The source tree keeps its comments; only the publication copy loses them.
Both functions change comments and nothing else: every other token, and every
line break JavaScript's semicolon insertion could depend on, stays in place.
Licence comments (/*! … */, @license, @preserve) are always kept.
"""
import re

KEEP = re.compile(r"/\*!|/\*.*?@(?:license|preserve|cc_on)\b|//[#@]", re.S | re.I)

CSS_URL = re.compile(r"url\(\s*(?![\"'\s])(?:\\.|[^)\\])*\)?", re.I | re.S)
# A comment also separates tokens (`a/**/b` is two), so it goes only where a
# neighbour already does that job; elsewhere an empty comment stays behind.
CSS_LEFT, CSS_RIGHT = set(" \t\r\n\f{};,:()>"), set(" \t\r\n\f{};,)>")


def _string_end(source, i):
    """Index just past the quoted string that opens at source[i]."""
    quote, i = source[i], i + 1
    while i < len(source):
        if source[i] == "\\":
            i += 2
        elif source[i] == quote:
            return i + 1
        else:
            i += 1
    return i


def _alone_on_line(source, start, end):
    """(line start, next line start) if only whitespace shares the comment's lines."""
    line = source.rfind("\n", 0, start) + 1
    rest = re.compile(r"[ \t\r]*(?:\n|\Z)").match(source, end)
    if rest and not source[line:start].strip():
        return line, rest.end()
    return None


def strip_css(source):
    out, i, copied = [], 0, 0
    while i < len(source):
        char = source[i]
        if char in "\"'":
            i = _string_end(source, i)
        elif char in "uU" and (match := CSS_URL.match(source, i)):
            i = match.end()
        elif source.startswith("/*", i):
            end = source.find("*/", i + 2)
            if end < 0:
                raise ValueError("unclosed CSS comment")
            end += 2
            if not KEEP.match(source[i:end]):
                whole = _alone_on_line(source, i, end)
                if whole and whole[0] >= copied:
                    out.append(source[copied:whole[0]])
                    end = whole[1]
                else:
                    out.append(source[copied:i])
                    left = source[i - 1] if i else " "
                    right = source[end] if end < len(source) else " "
                    if left not in CSS_LEFT and right not in CSS_RIGHT:
                        out.append("/**/")
                copied = end
            i = end
        else:
            i += 1
    return "".join(out) + source[copied:]


# After these a slash opens a regular expression; after a value it divides.
REGEX_WORDS = {"return", "typeof", "case", "in", "of", "delete", "void", "throw", "new", "do",
               "else", "instanceof", "yield", "await"}
WORD = re.compile(r"[\w$\\\u0080-\U0010ffff]+")
REGEX = re.compile(r"/(?![*/])(?:\\.|\[(?:\\.|[^\]\\\n])*\]|[^/\\\[\n])+/[a-z]*")


def strip_js(source):
    """Drop comments that have their line, or lines, to themselves.

    A trailing comment stays. So does the whole file when a slash cannot be
    told apart from a division without parsing: comments are not worth a
    broken script. tools/test_comments.py compares the tokens of every
    published script with its source, using Node's own parser.
    """
    out, i, copied, previous = [], 0, 0, ""
    templates = []          # brace depth inside each open `${ … }`
    size = len(source)

    def template(at):
        """Past the literal's closing backtick, or into its next `${`."""
        while at < size:
            if source[at] == "\\":
                at += 2
            elif source[at] == "`":
                return at + 1, False
            elif source.startswith("${", at):
                return at + 2, True
            else:
                at += 1
        return at, False

    while i < size:
        char = source[i]
        if char.isspace():
            i += 1
        elif source.startswith(("//", "/*"), i):
            if source[i + 1] == "/":
                end = source.find("\n", i)
                end = size if end < 0 else end
            else:
                end = source.find("*/", i + 2)
                if end < 0:
                    return source
                end += 2
            whole = None if KEEP.match(source[i:end]) else _alone_on_line(source, i, end)
            if whole and whole[0] >= copied:
                out.append(source[copied:whole[0]])
                copied = end = whole[1]
            i = end
        elif char in "\"'":
            i, previous = _string_end(source, i), "value"
        elif char == "`" or (char == "}" and templates and not templates[-1]):
            if char == "}":
                templates.pop()
            i, opened = template(i + 1)
            if opened:
                templates.append(0)
            previous = "(" if opened else "value"
        elif char == "/":
            if previous == "}":
                return source           # a block or an object? only a parser knows
            if previous in ("value", ")", "]"):
                i, previous = i + 1, "/"
            else:
                match = REGEX.match(source, i)
                if not match:
                    return source
                i, previous = match.end(), "value"
        elif match := WORD.match(source, i):
            i = match.end()
            previous = "(" if match.group() in REGEX_WORDS else "value"
        else:
            if templates and char in "{}":
                templates[-1] += 1 if char == "{" else -1
            i, previous = i + 1, char
    return "".join(out) + source[copied:]
