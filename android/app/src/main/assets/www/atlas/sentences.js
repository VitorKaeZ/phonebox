// Spec 1 Phase 8: Markdown stripping and sentence splitting for sentence-by-sentence TTS.
// Rules:
// - Strip markdown formatting and drop fenced code blocks so TTS speaks natural Portuguese.
// - Never split inside decimals/thousands (12.500,00), URLs, or common abbreviations (Sr., Sra., Dr., etc.).
// - Merge very short consecutive sentences up to 300 chars; split oversized chunks >600 chars on commas/spaces.
// - Streaming extractor emits only closed sentences while streaming, flushing the rest on 'done'.

const ABBREV = /\b(?:sr|sra|srta|dr|dra|prof|profa|eng|etc|ex|vs|obs|fig|tel|pag|pág|art|inc|nº|nr|av|r|st|ltda|s\.a|p|pp)$/i;
const MERGE_LIMIT = 300;
const MAX_CHUNK = 600;

export function stripMarkdownForSpeech(raw) {
  if (!raw || typeof raw !== 'string') return '';
  let s = raw;
  // Drop fenced code blocks completely
  s = s.replace(/```[\s\S]*?```/g, ' ');
  // Drop markdown images
  s = s.replace(/!\[[^\]]*\]\([^)]*\)/g, ' ');
  // Links [label](url) -> label
  s = s.replace(/\[([^\]]+)\]\([^)]*\)/g, '$1');
  // Bare URLs
  s = s.replace(/https?:\/\/\S+/gi, ' ');
  // Inline code -> keep text without backticks
  s = s.replace(/`([^`]+)`/g, '$1');
  // Headings, blockquotes, list markers, table pipes
  s = s.replace(/^[ \t]*#{1,6}[ \t]+/gm, '');
  s = s.replace(/^[ \t]*>[ \t]?/gm, '');
  s = s.replace(/^[ \t]*[-*+][ \t]+/gm, '');
  s = s.replace(/^[ \t]*\d+\.[ \t]+/gm, '');
  s = s.replace(/\|/g, ', ');
  // Emphasis / strikethrough markers
  s = s.replace(/(\*\*|__|~~|\*|_)/g, '');
  // Collapse whitespace
  s = s.replace(/\r?\n{2,}/g, '. ');
  s = s.replace(/\s+/g, ' ').trim();
  return s;
}

function splitLong(chunk) {
  if (chunk.length <= MAX_CHUNK) return [chunk];
  const out = [];
  let rest = chunk;
  while (rest.length > MAX_CHUNK) {
    const slice = rest.slice(0, MAX_CHUNK);
    let cut = Math.max(slice.lastIndexOf('; '), slice.lastIndexOf(': '), slice.lastIndexOf(', '));
    if (cut < 180) cut = slice.lastIndexOf(' ');
    if (cut < 80) cut = MAX_CHUNK;
    else cut += 1;
    out.push(rest.slice(0, cut).trim());
    rest = rest.slice(cut).trim();
  }
  if (rest) out.push(rest);
  return out;
}

function findSentenceEnds(text) {
  const cuts = [];
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (ch !== '.' && ch !== '!' && ch !== '?' && ch !== '…') continue;
    // Skip repeated dots like "..."
    let end = i;
    while (end + 1 < text.length && text[end + 1] === ch) end++;
    const next = text[end + 1];
    // Require whitespace or end-of-string after punctuation (protects 12.500,00 and domain.com)
    if (next !== undefined && !/\s/.test(next)) {
      i = end;
      continue;
    }
    if (ch === '.') {
      const before = text.slice(Math.max(0, i - 16), i);
      if (ABBREV.test(before)) {
        i = end;
        continue;
      }
      // Single initial like "A."
      if (/(?:^|\s)[A-ZÁÉÍÓÚÂÊÔÃÕ]$/.test(before)) {
        i = end;
        continue;
      }
    }
    cuts.push(end + 1);
    i = end;
  }
  return cuts;
}

function packSentences(rawSentences) {
  const expanded = [];
  for (const s of rawSentences) {
    const t = s.trim();
    if (!t) continue;
    expanded.push(...splitLong(t));
  }
  const merged = [];
  for (const piece of expanded) {
    const prev = merged[merged.length - 1];
    if (prev && prev.length + 1 + piece.length <= MERGE_LIMIT) {
      merged[merged.length - 1] = `${prev} ${piece}`;
    } else {
      merged.push(piece);
    }
  }
  return merged;
}

export function splitIntoSpeechChunks(markdown) {
  const clean = stripMarkdownForSpeech(markdown);
  if (!clean) return [];
  const cuts = findSentenceEnds(clean);
  const parts = [];
  let start = 0;
  for (const cut of cuts) {
    parts.push(clean.slice(start, cut));
    start = cut;
  }
  if (start < clean.length) parts.push(clean.slice(start));
  return packSentences(parts);
}

/**
 * Incremental streaming extractor: tracks how much of the cleaned text has already been emitted
 * and only emits CLOSED sentences (ending in punctuation + space) until flush() is called on 'done'.
 */
export function createSpeechStreamExtractor() {
  let cursor = 0;
  let pendingShort = '';

  return {
    push(fullMarkdown) {
      // Wait if inside an unclosed fenced code block
      const fenceCount = (fullMarkdown.match(/```/g) || []).length;
      if (fenceCount % 2 === 1) return [];
      const clean = stripMarkdownForSpeech(fullMarkdown);
      if (clean.length <= cursor) return [];
      const tail = clean.slice(cursor);
      const cuts = findSentenceEnds(tail);
      // Only emit cuts that are followed by whitespace (confirming the sentence really ended)
      const closed = cuts.filter((c) => c < tail.length && /\s/.test(tail[c]));
      if (!closed.length) return [];

      const ready = [];
      let localStart = 0;
      for (const cut of closed) {
        const piece = tail.slice(localStart, cut).trim();
        localStart = cut;
        if (!piece) continue;
        if (pendingShort) {
          if (pendingShort.length + 1 + piece.length <= MERGE_LIMIT) {
            pendingShort = `${pendingShort} ${piece}`;
            if (pendingShort.length >= 70) {
              ready.push(...splitLong(pendingShort));
              pendingShort = '';
            }
            continue;
          }
          ready.push(...splitLong(pendingShort));
          pendingShort = piece.length < 70 ? piece : '';
          if (!pendingShort) ready.push(...splitLong(piece));
        } else if (piece.length < 70) {
          pendingShort = piece;
        } else {
          ready.push(...splitLong(piece));
        }
      }
      cursor += localStart;
      return ready;
    },
    flush(fullMarkdown) {
      const clean = stripMarkdownForSpeech(fullMarkdown);
      const tail = clean.slice(cursor).trim();
      cursor = clean.length;
      const combined = [pendingShort, tail].filter(Boolean).join(' ').trim();
      pendingShort = '';
      if (!combined) return [];
      return packSentences([combined]);
    },
    reset() {
      cursor = 0;
      pendingShort = '';
    },
  };
}
