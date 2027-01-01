/* Unfold Round 2 Create / Import Studio: schema inspection, JSON auto-repair, and one-shot Markdown-to-lesson converter. */
(function () {
  "use strict";
  const U = window.Unfold;
  if (!U) return;

  // The Diff dialog takes 256 KB (DIFF_LIMIT), and indented lesson JSON spends at most 24 characters on each
  // of those, so any deck it makes can be exported and imported again.
  const IMPORT_LIMIT = 24 * 256 * 1024;
  const MARKDOWN_LIMIT = 128 * 1024;
  const CODE_LANG_MAP = {
    js: "javascript",
    jsx: "javascript",
    javascript: "javascript",
    ts: "javascript",
    typescript: "javascript",
    py: "python",
    python: "python",
    html: "htmlmixed",
    htmlmixed: "htmlmixed",
    xml: "htmlmixed",
    css: "css",
    c: "clike",
    "c#": "clike",
    csharp: "clike",
    cpp: "clike",
    "c++": "clike",
    java: "clike",
    go: "clike",
    rust: "clike",
    clike: "clike",
  };
  const LANG_EXT = {
    javascript: "script.js",
    python: "script.py",
    htmlmixed: "index.html",
    css: "styles.css",
    clike: "main.c",
  };

  /* Strip trailing commas before } or ] outside JSON string literals. */
  function stripTrailingCommas(text) {
    let out = "";
    let inString = false;
    let escaped = false;
    let changed = false;
    for (let i = 0; i < text.length; i++) {
      const ch = text[i];
      if (inString) {
        out += ch;
        if (escaped) escaped = false;
        else if (ch === "\\") escaped = true;
        else if (ch === '"') inString = false;
        continue;
      }
      if (ch === '"') {
        inString = true;
        out += ch;
        continue;
      }
      if (ch === ",") {
        let j = i + 1;
        while (j < text.length && /\s/.test(text[j])) j++;
        if (text[j] === "}" || text[j] === "]") {
          changed = true;
          continue;
        }
      }
      out += ch;
    }
    return { text: out, changed };
  }

  function looksLikeJson(raw) {
    const trimmed = raw.trim();
    if (!trimmed) return false;
    if (/^\s*[{[]/.test(trimmed)) return true;
    // A single standalone fenced JSON block (nothing outside the fence)
    if (/^```(?:json|jsonc)?\s*\n[\s\S]*```$/i.test(trimmed) && (trimmed.match(/^```/gm) || []).length === 2) return true;
    // Prose wrapping a lesson JSON object (must look like an Unfold lesson, not a Markdown doc with JSON examples)
    if (/"beats"\s*:/.test(trimmed) && trimmed.includes("{") && !/^#{1,3}\s+/m.test(trimmed)) return true;
    return false;
  }

  function diagnoseJsonError(candidate, error) {
    const msg = String(error?.message || "");
    let braces = 0;
    let brackets = 0;
    let inString = false;
    let escaped = false;
    for (let i = 0; i < candidate.length; i++) {
      const ch = candidate[i];
      if (inString) {
        if (escaped) escaped = false;
        else if (ch === "\\") escaped = true;
        else if (ch === '"') inString = false;
        continue;
      }
      if (ch === '"') inString = true;
      else if (ch === "{") braces++;
      else if (ch === "}") braces--;
      else if (ch === "[") brackets++;
      else if (ch === "]") brackets--;
    }
    if (inString) {
      return "JSON syntax error: unclosed quote. Check that every string closes with \".";
    }
    if (braces > 0) {
      return `JSON looks incomplete (${braces} unclosed '{'). Paste the full JSON object.`;
    }
    if (brackets > 0) {
      return `JSON looks incomplete (${brackets} unclosed '['). Paste the full JSON object.`;
    }
    const posMatch = /position\s+(\d+)/i.exec(msg);
    if (posMatch) {
      const pos = Number(posMatch[1]);
      const prefix = candidate.slice(0, pos);
      const line = prefix.split("\n").length;
      return `JSON syntax error near line ${line}: check for a missing comma, colon, or quote.`;
    }
    return "Could not read that lesson JSON. Check for syntax issues or paste the full JSON object returned by Claude or ChatGPT.";
  }

  function repairSmartQuoteDelimiters(input) {
    if (!/[“”]/.test(input)) return input;

    const whitespace = /[ \t\r\n]*/y;
    const primitive = /(?:true|false|null|-?(?:0|[1-9]\d*)(?:\.\d+)?(?:[eE][+-]?\d+)?)/y;
    const stringPart = /[^"\\“”\u0000-\u001f]+|\\(?:["\\/bfnrt]|u[0-9a-fA-F]{4})|[“”]/y;
    const pending = [{ index: 0, closing: "", expect: "value", text: "" }];
    const visited = new Set();
    // Recovery is opportunistic, not a general JSON parser. Budget all
    // speculative scanning and alternative construction, before allocating.
    // Failure preserves the input for normal syntax diagnostics.
    let budget = Math.min(24_000_000, Math.max(65_536, input.length * 16));
    let alternativeBytes = 2_000_000;
    const maxAlternatives = 256;
    const charge = units => (budget -= units) >= 0;

    while (pending.length) {
      let { index, closing, expect, text } = pending.pop();
      while (true) {
        whitespace.lastIndex = index;
        const space = whitespace.exec(input)[0];
        if (!charge(space.length + 1)) return input;
        text += space;
        index = whitespace.lastIndex;
        if (index === input.length) {
          if (!closing && expect === "separator") return text;
          break;
        }

        // The syntax of the remaining input depends only on this parser state.
        if (!charge(closing.length + 1)) return input;
        const state = `${index}:${closing}:${expect}`;
        if (visited.has(state)) break;
        if (visited.size >= 32_768) return input;
        visited.add(state);

        const ch = input[index];
        const closer = closing[closing.length - 1];
        if (ch === closer && (expect !== "value" || ch === "]")) {
          closing = closing.slice(0, -1);
          expect = "separator";
        } else if (expect === "separator") {
          if (ch !== "," || !closer) break;
          expect = closer === "}" ? "key" : "value";
        } else if (ch === '"' || ch === "“" || ch === "”") {
          const endings = [];
          stringPart.lastIndex = index + 1;
          while (stringPart.lastIndex < input.length) {
            const end = stringPart.lastIndex;
            const quote = input[end];
            if (quote === '"' || quote === "“" || quote === "”") {
              whitespace.lastIndex = end + 1;
              whitespace.exec(input);
              if (!charge(whitespace.lastIndex - end)) return input;
              const following = input[whitespace.lastIndex];
              const key = expect === "key";
              const validBoundary = key ? following === ":"
                : closer ? following === "," || following === closer
                  : following === undefined;
              if (validBoundary) {
                const nextIndex = key ? whitespace.lastIndex + 1 : end + 1;
                if (pending.length + endings.length >= maxAlternatives ||
                    (endings.length && (alternativeBytes -= 2 * (text.length + nextIndex - index + closing.length + 1)) < 0)) return input;
                const choice = {
                  index: nextIndex,
                  closing,
                  expect: key ? "value" : "separator",
                  text: text + '"' + input.slice(index + 1, end) + '"' + input.slice(end + 1, nextIndex),
                };
                // Prefer a straight closing quote when the rest of the JSON also fits.
                if (quote === '"') endings.unshift(choice);
                else endings.push(choice);
              }
            }
            if (!stringPart.exec(input)) break;
            if (!charge(stringPart.lastIndex - end)) return input;
          }
          for (const ending of endings.reverse()) pending.push(ending);
          break;
        } else if (expect === "key") {
          break;
        } else if (ch === "{" || ch === "[") {
          closing += ch === "{" ? "}" : "]";
          expect = ch === "{" ? "key" : "value";
        } else {
          primitive.lastIndex = index;
          const token = primitive.exec(input);
          if (!token) break;
          text += token[0];
          index = primitive.lastIndex;
          expect = "separator";
          continue;
        }
        text += ch;
        index++;
      }
    }
    return input;
  }

  // Preserve the pre-existing linear repair for cases beyond the bounded
  // enhanced search (notably long all-curly JSON). It never adds a new repair
  // interpretation beyond what the previous product already supported.
  function legacySmartQuoteDelimiters(input) {
    let output = "", inString = false, escaped = false;
    for (const ch of input) {
      if (inString) {
        output += ch;
        if (escaped) escaped = false;
        else if (ch === "\\") escaped = true;
        else if (ch === '"') inString = false;
      } else if (ch === '"') {
        inString = true;
        output += ch;
      } else if (ch === "“" || ch === "”") {
        output += '"';
      } else {
        output += ch;
      }
    }
    return output;
  }

  function isScalarContinuation(text) {
    // A standalone scalar or a sequence of scalars is JSON, not commentary.
    // A scalar followed by a comma is also an explicit JSON continuation.
    // Sticky tokens advance monotonically, without backtracking over sequences.
    const scalar = /(?:true|false|null|-?(?:0|[1-9]\d*)(?:\.\d+)?(?:[eE][+-]?\d+)?)/y;
    const whitespace = /\s*/y;
    let index = 0;
    while (index < text.length) {
      scalar.lastIndex = index;
      if (!scalar.exec(text)) return false;
      index = scalar.lastIndex;
      whitespace.lastIndex = index;
      whitespace.exec(text);
      const next = whitespace.lastIndex;
      if (next === text.length || text[next] === ",") return true;
      if (next === index) return false;
      index = next;
    }
    return false;
  }

  function isSurroundingProse(text) {
    if (!text) return true;
    // A separate JSON value or continuation is not explanatory prose.
    // Containers at the boundary, quoted keys and adjacent quoted values
    // are ambiguous; keep the original input for syntax diagnostics.
    // A numbered prose note may begin with an integer and comma, but must
    // immediately continue with words rather than JSON tokens or a property.
    const numberedProse = /^(?:0|[1-9]\d*),[ \t]+(?!(?:true|false|null)\b)\p{L}+[ \t]+\p{L}/u.test(text);
    if (/^```/.test(text) || /^[,:\[\]{}]/.test(text) || /[{}]/.test(text) ||
        (isScalarContinuation(text) && !numberedProse) ||
        /["“”][^"“”\r\n]*["“”]\s*:|["“”]\s*,\s*["“”]/.test(text)) return false;

    let closing = "", escaped = false, brackets = 0, hasWords = false;
    let position = 0, leadingQuote = /^["“]/.test(text);
    for (const ch of text) {
      position += ch.length;
      if (closing) {
        if (escaped) escaped = false;
        else if (ch === "\\") escaped = true;
        else if (ch === closing) {
          closing = "";
          if (leadingQuote && isScalarContinuation(text.slice(position).trimStart())) return false;
          leadingQuote = false;
        }
      } else if (ch === '"') closing = '"';
      else if (ch === "“") closing = "”";
      else if (ch === "”") return false;
      else if (ch === "[") {
        // Inline bracketed prose requires actual prose before the bracket.
        if (!hasWords || ++brackets > 16) return false;
      } else if (ch === "]") {
        if (!brackets) return false;
        brackets--;
      } else if (!brackets && /\p{L}/u.test(ch)) {
        hasWords = true;
      }
    }
    // A leading quoted phrase must be followed by real, unquoted prose;
    // a standalone string (or incomplete quote/bracket) is not a note.
    return !closing && !brackets && hasWords;
  }

  function parseJsonWithRepair(raw) {
    const warnings = [];
    let repaired = false;
    let candidate = raw.trim();

    const fenceMatch = /```(?:json|jsonc)?\s*\n([\s\S]*?)```/i.exec(candidate);
    if (fenceMatch) {
      candidate = fenceMatch[1].trim();
      repaired = true;
      warnings.push("Extracted JSON from markdown code fence.");
    } else {
      const firstBrace = candidate.indexOf("{");
      const lastBrace = candidate.lastIndexOf("}");
      if (firstBrace > 0 || (lastBrace >= 0 && lastBrace < candidate.length - 1)) {
        // Trim only clear surrounding prose; do not discard JSON values
        // or incomplete/mismatched structural delimiters after the object.
        const trailing = candidate.slice(lastBrace + 1);
        const suffix = trailing.trimStart();
        // A single closing Markdown fence on its own line is harmless
        // framing, unlike inline/multiple fences or a JSON delimiter.
        const loneClosingFence = trailing.trim() === "```" && trailing.includes("\n");
        if (firstBrace >= 0 && lastBrace > firstBrace && (loneClosingFence || isSurroundingProse(suffix))) {
          candidate = candidate.slice(firstBrace, lastBrace + 1);
          repaired = true;
          warnings.push("Trimmed surrounding prose outside the JSON object.");
        }
      }
    }

    try {
      return { value: JSON.parse(candidate), repaired, warnings };
    } catch (firstErr) {
      let next = candidate;
      const enhanced = repairSmartQuoteDelimiters(next);
      const smartQuoted = enhanced === next ? legacySmartQuoteDelimiters(next) : enhanced;
      if (smartQuoted !== next) {
        next = smartQuoted;
        repaired = true;
        warnings.push("Replaced curly quotes with straight JSON quotes.");
      }
      const noTrailing = stripTrailingCommas(next);
      if (noTrailing.changed) {
        next = noTrailing.text;
        repaired = true;
        warnings.push("Removed trailing commas from JSON.");
      }
      try {
        return { value: JSON.parse(next), repaired, warnings };
      } catch (secondErr) {
        return { error: diagnoseJsonError(next, secondErr || firstErr), warnings };
      }
    }
  }

  function summarizeLesson(lesson) {
    const chapters = [];
    const blockCounts = {};
    let hasCode = false;
    lesson.beats.forEach((beat, index) => {
      if (beat.chapter || !chapters.length) {
        chapters.push({ name: beat.chapter || "Start", from: index, count: 0 });
      }
      chapters[chapters.length - 1].count++;
      for (const action of beat.do || []) {
        if (action.show?.type) {
          blockCounts[action.show.type] = (blockCounts[action.show.type] || 0) + 1;
        } else if (action.edit) {
          hasCode = true;
          blockCounts.code = (blockCounts.code || 0) + 1;
        }
      }
    });
    return {
      title: lesson.title,
      kind: lesson.kind,
      layout: hasCode ? "code" : "board",
      beatCount: lesson.beats.length,
      chapterCount: chapters.length,
      chapters,
      blockCounts,
      outline: lesson.beats.slice(0, 4).map((beat, i) => ({
        step: i + 1,
        chapter: beat.chapter || "",
        say: beat.say,
      })),
    };
  }

  function cleanInlinePlain(text) {
    return String(text || "")
      .replace(/\[([^\]]+)\]\([^)]+\)/g, "$1")
      .replace(/\s+/g, " ")
      .trim();
  }

  function firstSentence(text, maxLen = 175) {
    const clean = cleanInlinePlain(text).replace(/\*\*|`/g, "");
    if (!clean) return "";
    const match = /^(.+?[.!?])(?:\s|$)/.exec(clean);
    const chosen = match && match[1].length >= 16 ? match[1] : clean;
    return chosen.length > maxLen ? chosen.slice(0, maxLen - 1).trimEnd() + "…" : chosen;
  }

  function splitSentences(text) {
    const clean = cleanInlinePlain(text);
    if (!clean) return [];
    const parts = clean.split(/(?<=[.!?])\s+(?=[A-Z0-9`*"'])/).map(s => s.trim()).filter(Boolean);
    return parts.length ? parts : [clean];
  }

  function detectTakeaway(line) {
    const stripped = line.replace(/^\*\*([^*]+)\*\*/, "$1").trim();
    const match = /^(takeaway|key idea|remember|careful|watch out|summary|rule)\s*:\s*(.+)$/i.exec(stripped);
    if (!match) return null;
    const label = match[1].toLowerCase();
    const tone = label === "watch out" ? "bad" : label === "careful" ? "warn" : "good";
    return { text: match[2].trim(), tone };
  }

  function markdownToLesson(raw) {
    const lines = String(raw || "").replace(/\r\n?/g, "\n").split("\n");
    let title = "";
    let currentChapter = "";
    const sections = [];
    let activeSection = null;

    const ensureSection = chapterName => {
      if (!activeSection || (chapterName && activeSection.chapter !== chapterName)) {
        activeSection = { chapter: chapterName || currentChapter || "Start", items: [] };
        sections.push(activeSection);
      }
      return activeSection;
    };

    let i = 0;
    while (i < lines.length) {
      const startIdx = i;
      const line = lines[i];
      const trimmed = line.trim();
      if (!trimmed || /^---+$|^\*\*\*+$/.test(trimmed)) { i++; continue; }

      // Fenced code block (matches ```lang, ```c#, ``` js, ```ts meta; rejects inline ```code```)
      const fence = /^```([^\n`]*)$/.exec(trimmed);
      if (fence) {
        const langRaw = fence[1].trim().split(/\s+/)[0].toLowerCase();
        const codeLines = [];
        i++;
        while (i < lines.length && !/^```\s*$/.test(lines[i].trim())) {
          codeLines.push(lines[i]);
          i++;
        }
        if (i < lines.length) i++;
        if (codeLines.some(l => l.trim())) {
          ensureSection().items.push({ kind: "code", lang: CODE_LANG_MAP[langRaw] || "", lines: codeLines });
        }
        continue;
      }

      // Headings
      const h1 = /^#\s+(.+)$/.exec(trimmed);
      if (h1 && !title) {
        title = cleanInlinePlain(h1[1]).slice(0, 70);
        i++;
        continue;
      }
      const hSub = /^#{1,3}\s+(.+)$/.exec(trimmed);
      if (hSub) {
        const name = cleanInlinePlain(hSub[1]).slice(0, 40);
        if (!title) {
          title = cleanInlinePlain(hSub[1]).slice(0, 70);
        } else {
          currentChapter = name;
          ensureSection(name);
        }
        i++;
        continue;
      }

      // Blockquote
      if (/^>\s?/.test(trimmed)) {
        const quoteLines = [];
        while (i < lines.length && /^>\s?/.test(lines[i].trim())) {
          quoteLines.push(lines[i].trim().replace(/^>\s?/, ""));
          i++;
        }
        const joined = quoteLines.join(" ").trim();
        const alertMatch = /^\[!(NOTE|TIP|IMPORTANT|WARNING|CAUTION)\]\s*(.*)$/i.exec(joined);
        if (alertMatch) {
          const kind = alertMatch[1].toUpperCase();
          const tone = (kind === "WARNING" || kind === "CAUTION") ? "warn" : "good";
          const body = alertMatch[2].trim();
          if (body) ensureSection().items.push({ kind: "callout", text: body, tone });
        } else if (joined) {
          const byMatch = /^(.+?)\s+[—–-]{1,2}\s+([^—–-]{2,60})$/.exec(joined);
          ensureSection().items.push(
            byMatch
              ? { kind: "quote", text: byMatch[1].replace(/^["“]|["”]$/g, "").trim(), by: byMatch[2].trim() }
              : { kind: "quote", text: joined.replace(/^["“]|["”]$/g, "").trim() }
          );
        }
        continue;
      }

      // Bullet or numbered list
      if (/^(?:[-*+]\s+|\d+[.)]\s+)/.test(trimmed)) {
        const ordered = /^\d+[.)]\s+/.test(trimmed);
        const listItems = [];
        while (i < lines.length && /^(?:[-*+]\s+|\d+[.)]\s+)/.test(lines[i].trim())) {
          const itemText = lines[i].trim().replace(/^(?:[-*+]\s+|\d+[.)]\s+)/, "").trim();
          if (itemText) listItems.push(itemText);
          i++;
        }
        if (listItems.length) ensureSection().items.push({ kind: "list", ordered, items: listItems.slice(0, 12) });
        continue;
      }

      // Paragraph (accumulate consecutive plain lines; always consume at least the current line)
      const paraLines = [];
      const isBlockStart = s => /^(?:#{1,3}\s|```[^\n`]*$|>\s?|[-*+]\s|\d+[.)]\s|---+$|\*\*\*+$)/.test(s);
      while (i < lines.length) {
        const nextTrimmed = lines[i].trim();
        if (!nextTrimmed) break;
        if (paraLines.length > 0 && isBlockStart(nextTrimmed)) break;
        paraLines.push(nextTrimmed);
        i++;
      }
      const para = paraLines.join(" ").trim();
      if (para) {
        const takeaway = detectTakeaway(para);
        if (takeaway) ensureSection().items.push({ kind: "callout", text: takeaway.text, tone: takeaway.tone });
        else ensureSection().items.push({ kind: "paragraph", text: para });
      }
      if (i === startIdx) i++;
    }

    const beats = [];
    let hasCodeEdit = false;

    // Derive title if no # heading was present
    if (!title) {
      const firstPara = sections.flatMap(s => s.items).find(item => item.kind === "paragraph" || item.kind === "callout");
      title = firstPara ? firstSentence(firstPara.text, 56) : "Markdown Explainer";
    }

    // Build beat 0 as title card
    let introSub = "";
    let introFull = "";
    let introSay = "";
    if (sections.length && sections[0].items.length && sections[0].items[0].kind === "paragraph" && sections[0].chapter === "Start") {
      const intro = sections[0].items.shift();
      introFull = cleanInlinePlain(intro.text);
      introSub = introFull.slice(0, 140);
      introSay = firstSentence(intro.text, 180);
    } else {
      introSay = `Let’s walk through ${title} step by step.`;
    }
    beats.push({
      chapter: sections[0]?.chapter === "Start" ? "Overview" : (sections[0]?.chapter || "Overview"),
      say: introSay,
      do: [{ show: { type: "title", text: title, ...(introSub ? { sub: introSub } : {}) } }],
    });

    // Convert remaining sections into beats (capped cleanly at 18 beats by cleanScript)
    for (let sIdx = 0; sIdx < sections.length; sIdx++) {
      const sec = sections[sIdx];
      let chapterAssigned = sIdx === 0;
      const attachChapter = beat => {
        if (!chapterAssigned && sec.chapter) {
          beat.chapter = sec.chapter;
          chapterAssigned = true;
        }
        return beat;
      };

      for (const item of sec.items) {
        if (beats.length >= 17) break;
        if (item.kind === "paragraph") {
          beats.push(attachChapter({
            say: firstSentence(item.text, 180),
            do: [{ show: { type: "text", text: item.text.slice(0, 380) } }],
          }));
        } else if (item.kind === "list") {
          const lead = item.items.length === 1
            ? `Key point: ${firstSentence(item.items[0], 140)}`
            : `Here are the ${item.items.length} key steps: ${firstSentence(item.items[0], 110)}`;
          beats.push(attachChapter({
            say: lead.slice(0, 220),
            do: [{ show: { type: "list", items: item.items, ordered: item.ordered, hot: 0 } }],
          }));
        } else if (item.kind === "code") {
          const codeText = item.lines.join("\n").slice(0, 2800);
          if (item.lang) {
            hasCodeEdit = true;
            beats.push(attachChapter({
              say: `Inspect the ${item.lang} code for ${sec.chapter || "this step"}.`.slice(0, 220),
              do: [{ edit: { to: codeText, file: LANG_EXT[item.lang] || "snippet.txt", lang: item.lang } }],
            }));
          } else {
            beats.push(attachChapter({
              say: `Look closely at this code snippet for ${sec.chapter || "this step"}.`.slice(0, 220),
              do: [{ show: { type: "snippet", lines: item.lines.slice(0, 14) } }],
            }));
          }
        } else if (item.kind === "quote") {
          beats.push(attachChapter({
            say: firstSentence(item.text, 180),
            do: [{ show: { type: "quote", text: item.text.slice(0, 360), ...(item.by ? { by: item.by.slice(0, 100) } : {}) } }],
          }));
        } else if (item.kind === "callout") {
          beats.push(attachChapter({
            say: firstSentence(item.text, 180),
            do: [{ show: { type: "callout", text: item.text.slice(0, 360), tone: item.tone } }],
          }));
        }
      }
    }

    // If only 1–2 beats exist, try splitting multi-sentence text into additional beats
    if (beats.length < 3) {
      const expandable = sections.flatMap(s => s.items).filter(it => it.kind === "paragraph");
      if (expandable.length === 0 && introFull) {
        const sents = splitSentences(introFull);
        if (sents.length >= 2) {
          for (let k = 1; k < sents.length && beats.length < 3; k++) {
            beats.push({
              say: firstSentence(sents[k], 180),
              do: [{ show: { type: k === sents.length - 1 ? "callout" : "text", text: sents[k], ...(k === sents.length - 1 ? { tone: "good" } : {}) } }],
            });
          }
        }
      }
    }

    if (beats.length < 3) {
      throw new Error("markdown too short");
    }

    const rawLesson = {
      kind: hasCodeEdit ? "Bug" : "Idea",
      title,
      shared: true,
      beats,
    };
    return U.generation.stripRunActions(U.generation.cleanScript(rawLesson));
  }

  function inspectInput(rawText) {
    const raw = String(rawText || "").trim();
    if (!raw) {
      return { ok: false, mode: "empty", repaired: false, lesson: null, summary: null, issues: [], warnings: [] };
    }
    const isJson = raw.length <= IMPORT_LIMIT && looksLikeJson(raw);
    if (!isJson && raw.length > MARKDOWN_LIMIT) {
      return {
        ok: false,
        mode: "oversize",
        repaired: false,
        lesson: null,
        summary: null,
        issues: ["That lesson is too large to import (limit is 6 MB for JSON, 128 KB for Markdown). Trim extra beats or code and try again."],
        warnings: [],
      };
    }

    if (isJson) {
      const parsed = parseJsonWithRepair(raw);
      if (parsed.error) {
        return {
          ok: false,
          mode: "invalid",
          repaired: false,
          lesson: null,
          summary: null,
          issues: [parsed.error],
          warnings: parsed.warnings || [],
        };
      }
      const data = parsed.value;
      const warnings = [...(parsed.warnings || [])];
      const issues = [];
      if (!data || typeof data !== "object" || Array.isArray(data)) {
        return {
          ok: false,
          mode: "invalid",
          repaired: parsed.repaired,
          lesson: null,
          summary: null,
          issues: ['Expected a top-level JSON object: {"kind":"Idea","title":"...","beats":[...]}.'],
          warnings,
        };
      }
      if (!Array.isArray(data.beats)) {
        return {
          ok: false,
          mode: "invalid",
          repaired: parsed.repaired,
          lesson: null,
          summary: null,
          issues: ['Missing "beats" array. Each lesson needs at least 3 beats with "say" and "do".'],
          warnings,
        };
      }

      // Collect helpful diagnostics before cleanScript filters them silently
      const knownTypes = new Set(U.blocks.types());
      const beatLimit = U.generation.beatLimit(data);
      const missingSay = [];
      const unknownBlocks = new Set();
      let runActionCount = 0;
      data.beats.slice(0, beatLimit).forEach((bt, idx) => {
        if (!bt || typeof bt !== "object" || !String(bt.say ?? "").trim()) {
          missingSay.push(idx + 1);
          return;
        }
        for (const act of Array.isArray(bt.do) ? bt.do : []) {
          if (act && act.run != null) runActionCount++;
          if (act && act.show && typeof act.show === "object" && act.show.type && !knownTypes.has(act.show.type)) {
            unknownBlocks.add(String(act.show.type).slice(0, 24));
          }
        }
      });
      if (runActionCount > 0) {
        warnings.push(`${runActionCount} "run" action${runActionCount === 1 ? "" : "s"} stripped for read-only safety.`);
      }
      if (unknownBlocks.size > 0) {
        warnings.push(`Skipped unrecognized block type${unknownBlocks.size === 1 ? "" : "s"}: ${[...unknownBlocks].join(", ")}.`);
      }
      if (data.beats.length > beatLimit) {
        warnings.push(`Trimmed lesson from ${data.beats.length} beats to the ${beatLimit}-beat player limit.`);
      }

      try {
        const cleaned = U.generation.cleanScript({ ...data, shared: true });
        const hasStage = cleaned.beats.some(beat => beat.do.some(action => action.show || action.edit?.to.trim()));
        if (!hasStage) {
          return {
            ok: false,
            mode: "invalid",
            repaired: parsed.repaired,
            lesson: null,
            summary: null,
            issues: ['That lesson has no board content or code to display. Add at least one "show" block (e.g. title, text, callout) or "edit" action.'],
            warnings,
          };
        }
        const safeLesson = U.generation.stripRunActions(cleaned);
        if (missingSay.length) {
          warnings.push(`Skipped beat${missingSay.length === 1 ? "" : "s"} ${missingSay.slice(0, 4).join(", ")} without "say" narration.`);
        }
        return {
          ok: true,
          mode: "json",
          repaired: parsed.repaired,
          lesson: safeLesson,
          summary: summarizeLesson(safeLesson),
          issues,
          warnings,
        };
      } catch (err) {
        const validBeatCount = data.beats.filter(bt => bt && typeof bt === "object" && String(bt.say ?? "").trim()).length;
        if (err?.message === "too short") {
          issues.push(
            `That lesson needs at least 3 beats with "say" narration (found ${validBeatCount}).` +
            (missingSay.length ? ` Add "say" text to beat${missingSay.length === 1 ? "" : "s"} ${missingSay.slice(0, 4).join(", ")}.` : "")
          );
        } else {
          issues.push("Could not read that lesson JSON. Paste the full JSON object returned by Claude or ChatGPT.");
        }
        return { ok: false, mode: "invalid", repaired: parsed.repaired, lesson: null, summary: null, issues, warnings };
      }
    }

    // Otherwise treat as Markdown / structured notes for one-shot conversion
    try {
      const lesson = markdownToLesson(raw);
      return {
        ok: true,
        mode: "markdown",
        repaired: false,
        lesson,
        summary: summarizeLesson(lesson),
        issues: [],
        warnings: [],
      };
    } catch {
      return {
        ok: false,
        mode: "invalid",
        repaired: false,
        lesson: null,
        summary: null,
        issues: [
          "Too short to build a lesson yet. Add at least 3 headings/paragraphs in Markdown, paste full JSON, or use Step 1 to generate a prompt for Claude or ChatGPT.",
        ],
        warnings: [],
      };
    }
  }

  const SAMPLES = {
    markdown: [
      "# Why 0.1 + 0.2 !== 0.3",
      "Floating-point math stores numbers in binary, where one tenth never terminates.",
      "",
      "## 1. Binary fractions",
      "Just as `1/3` repeats forever in base 10 (`0.3333...`), `1/10` repeats forever in base 2.",
      "- `0.5` is exact (`1/2`)",
      "- `0.25` is exact (`1/4`)",
      "- `0.1` repeats endlessly in binary",
      "",
      "## 2. The rounding artifact",
      "```js",
      "const sum = 0.1 + 0.2;",
      "// 0.30000000000000004",
      "const cents = (10 + 20) / 100;",
      "// 0.3",
      "```",
      "",
      "## 3. Takeaway",
      "Takeaway: Store money in integer cents, or round results before comparing.",
    ].join("\n"),
    json: JSON.stringify({
      kind: "Idea",
      title: "How Hash Tables Stay O(1)",
      beats: [
        {
          chapter: "Hashing",
          say: "A hash function turns any key straight into an array index.",
          do: [{ show: { type: "title", text: "Hash Tables", sub: "Instant lookup without scanning every item" } }],
        },
        {
          chapter: "Collisions",
          say: "When two keys land on the same slot, chaining stores them in a small bucket.",
          do: [
            { show: { type: "flow", nodes: ["Key", "Hash()", "Bucket", "Value"], hot: 2 } },
            { show: { type: "text", text: "Good hash functions spread keys evenly so buckets stay tiny." } },
          ],
        },
        {
          chapter: "Takeaway",
          say: "Keep the load factor low and lookups stay constant time on average.",
          do: [{ show: { type: "callout", text: "Resize the table before buckets grow long.", tone: "good" } }],
        },
      ],
    }, null, 2),
  };

  U.studio = {
    IMPORT_LIMIT,
    stripTrailingCommas,
    markdownToLesson,
    inspectInput,
    summarizeLesson,
    SAMPLES,
  };
})();
