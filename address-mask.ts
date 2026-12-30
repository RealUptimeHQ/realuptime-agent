/**
 * Hides sign-ins and secret addresses in text: `https://user:password@host`,
 * `Authorization` headers, webhook addresses and the like.
 *
 * A copy of the server's `packages/db/address-mask.ts`, because this program
 * takes no workspace imports. The server cleans what an agent sends too, but
 * it cannot recognize a sign-in the agent has already cut in half.
 * `agent-go/addressmask` is the Go version.
 */

const HIDDEN = "***";
const HIDDEN_ADDRESS = "<url>";
const TOO_DEEP = "text withheld: it is encoded too often";
const TOO_LONG = "text withheld: it is too long to be cleaned";
const UNCLEANED = "text withheld: it could not be cleaned";
const UNREAD = "value withheld: it could not be read";
const LONGEST_TEXT = 256 * 1024;
const MOST_READ = 3 * LONGEST_TEXT;
const LONGEST_SIGN_IN = 16 * 1024;
const LONGEST_LOOSE = 4 * 1024;
const MOST_MAILS = 4;
const MOST_SIGNS = 16;
const MOST_ROUNDS = 8;
const PROSE_WORDS = 8;
const JUDGED = 400;
const OPENER = /(?:https?|wss?|ftp):(?:\\{0,8}\/|\\\\)*|\b[a-z][a-z0-9+.-]{0,31}:(?:\\{0,8}\/){2}/gi;
const FULL_OPENER = /(?:https?|wss?|ftp):\/\/|\b[a-z][a-z0-9+.-]{0,31}:\/\//gi;
const NEXT_OPENER = /[\s,;"'(\[<](?:s3|ws|[a-z][a-z+-]{2,31}):(?:\\{0,8}\/){2}[^\s@]/i;
const NEXT_LINK = /[)\]},;][^\w)\]},;]*[a-z][a-z0-9+.-]*$/i;
const HOST_START = /^(?:\[[0-9a-f:.]+\]|[a-z0-9][a-z0-9.-]*)(?::\d{1,5})?/i;
const HOST_PORT = /^(?:\[[0-9a-f:.]+\]|[a-z0-9][a-z0-9.-]*):\d{1,5}(?:[^\w:]|$)/i;
const HOST_SIGNS = /^[a-z0-9_.-]+$/i;
const LAST_LABEL = /^[a-z][a-z0-9-]*[a-z0-9]$/i;
const IPV4 = /^\d{1,3}(?:\.\d{1,3}){3}$/;
const MAIL_HOST = /^[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)*\.[A-Za-z]{2,}(?:[^\w@:-]|:?$|:[^\w])/;
const MAIL_NAME = /^[\w.%+-]+$/;
const MAIL_QUERY = /^\/?[\w./-]*\?(?:[\w-]+=[\w.%+-]*&)*(?:[\w-]*mail|user(?:name)?|login|account|contact|from|to|cc|bcc)=[\w.%+-]+$/i;
const RELEASE = /^(?:sha(?:1|256|512):|v?\d+\.\d+\.\d+(?:[-+_][\w.+-]*)?(?:[/,:;)]|\\[A-Za-z]|\.?(?:\s|$)))/i;
const LINE_NUMBER = /^:\d{1,6}(?:[\s),.;:]|$)/;
const CLOCK_START = /^(?:\d{4}-\d{2}-\d{2}T)?\d{1,2}$/;
const CLOCK_END = /^\d{2}(?::\d{2})?(?:[.,]\d+)?(?:[AaPp][Mm]|Z)?/;
const MAIL_LABEL = /^(?:mailto|e?mail|from|to|cc|bcc|sender|recipient|contact|address|by|for)$/i;
const PACKAGES = /^(?:npm|jsr|workspace|file|https?|wss?|ftp)$/i;
const JSON_JOINT = /\\{0,16}["'](?:\s*[,:}\]>)]|\s)/g;
const CLOSING = /\\{0,16}["'](?:\s*[,:}\]>)]|\s|$)/;
const JSON_KEY_END = /^\s*(?:\\{0,16}["'[{]|-?\d+(?:\.\d+)?\s*[,}\]]|true|false|null)/;
const IPV6 = /^[0-9a-f]*:[0-9a-f:.]*\]/i;
const PLAIN_WORD = /^[("'[<{]*[A-Za-z]+[)"'>\]},;:!.?]*$/;
const SPOKEN_WORD = /^[("'[<{]*(?:[A-Z]?[a-z]+|[A-Z]+)[)"'>\]},;:!.?]*$/;
const TERM = /^(?:[A-Z]?[a-z]{2,}(?:[A-Z][a-z]+)*|[A-Z]{2,})$/;
const TEXT_ESCAPE = /(?<!\\)\\+(?:u[0-9a-f]{4}|[nrt"])|(?:^|\s)[*`]+/gi;
const JSON_PAIR = /"(?<=["\]}]\s*[,}\]][\s,{}[\]]*\\{0,16}")[\w.$@-]+\\{0,16}"\s*:/g;
const MARKUP_END = /["']>[\w.,?! -]*$/;
const MARKUP = /<(?:[a-z]+\s+[a-z-]+=\\{0,16}["']|\/[a-z]+>)/gi;
const TIMESTAMP = /\d{4}-\d{2}-\d{2}[T ]\d{2}(?::\d{2}(?::\d{2}(?:\.\d+)?(?:[+-]\d{2})?)?)?$/;
const AT_RULE = /^(?:media|font-face|import|charset|supports|keyframes|layer|page|container)[\s({"']/;
const PLACES = /(?<=\*)@|@(?=[[/a-z0-9])/gi;
const STACK_NAME = /[\r\n][^\S\r\n]*[\w$.<>/*[\]]*$/;
const STACK_PLACE = /^(?:(?:https?|file|webpack|webpack-internal|app):\/)?\/[^\s@]*:\d+(?:\s|$)/;
const SCOPED = /(?:node_modules|npm)\/$/;
const MAIL_BEFORE = /(?:^|[\s"'`=<>([:,;/])[\w.%+-]+$/;
const QUOTE_AT_END = /\\{0,16}["']$/;
const HEADER =
  /(\b(?:(?:proxy-)?authorization|x-api-key|x-auth-token|(?:set-)?cookie)\b[\\"'\]]*\s*[:=]\s*[[\\"']*)[^\s[\\"']/gi;
const LONE_TOKEN = /^(?:basic|bearer|negotiate|ntlm|apikey|jwt|dpop)\s+[^\s"'\\,;)\]}<]+|^token\s+[^\s"'\\,;)\]}<]*\d[^\s"'\\,;)\]}<]*/i;
const NO_VALUE = /^(?:[a-z]+\s*[<`)]|(?:required|missing|none|null|undefined|invalid|denied|failed|expired)\b|[a-z]{2,}[,.]?\s+[a-z]{2,}(?:[\s.,;:!)]|$))/i;
const BASIC = /(\bbasic\s+)([a-z0-9+/_-]{4,}={0,2})/gi;
const BEARER = /(\bbearer\s+)([\w.~+/-]{8,}=*)/gi;
const SCHEME_NAME = /\b(?:basic|bearer)\s/i;
const SECRET_KEY = /^(?:(?:proxy-)?authorization|x-api-key|x-auth-token|(?:set-)?cookie)$/i;
const JSON_TEXT = /"(?:[^"\\]|\\.)*"/g;
const LOOSE_MASK = /\b[a-z][a-z0-9+.-]{0,31}:((?:\\*\/)*(?:\\\\)*)\*\*\*@[^\s"'`<>()]*/gi;
const USER_ONLY = /(^|[^:\w\\/])(?:\\{0,8}\/){2}[^\s/@\\"'`<>]+@[^\s"'`<>()]*/g;
const CUT_SHORT =
  /((?:\b(?:https?|wss?|ftp):(?:\\{0,8}\/){1,3}|\b[a-z][a-z0-9+.-]{0,31}:(?:\\{0,8}\/){2,3})[^\s/:@\\"'`<>[]{0,200}:)([^\s/?#@"'`<>()\\]+)/i;
const CUT_AT_END =
  /((?:\b(?:https?|wss?|ftp):(?:\\{0,8}\/){1,3}|\b[a-z][a-z0-9+.-]{0,31}:(?:\\{0,8}\/){2,3})[^\s/:@\\"'`<>[]{0,200}:)([^\s/?#@]+)(?:&#x?[0-9a-f]{0,6})?$/i;
const CUT_ESCAPE =
  /((?:\b(?:https?|wss?|ftp):(?:\\{0,8}\/){1,3}|\b[a-z][a-z0-9+.-]{0,31}:(?:\\{0,8}\/){2,3}))[^\s/?#"'`<>()]*%(?:25)*[0-9a-f]?$/i;
const START_PORT = /^\d{1,5}(?::\d{1,6}){0,2}(?:\W|$)/;
const CUT_PORT = /^\d{1,5}(?::\d{1,6}){0,2}[,.;:!]*$/;
const ESCAPE =
  /%u([0-9a-f]{4})|%([0-9a-f]{2})|\\u([0-9a-f]{4})|\\x([0-9a-f]{2})|\\([/\\"'])|&#x([0-9a-f]{1,6});?|&#([0-9]{1,7});?|&(amp|lt|gt|quot|apos|colon|commat|sol|bsol|percnt|num|quest|period);/gi;
const ENTITIES: Record<string, string> = {
  amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", colon: ":", commat: "@", sol: "/", bsol: "\\", percnt: "%", num: "#", quest: "?", period: ".", equals: "=",
};

type Span = readonly [from: number, to: number, by?: string];
interface View {
  text: string;
  spans: Span[] | null;
}

const isBlank = (sign: string | undefined) => sign !== undefined && /\s/.test(sign);
const clip = (text: string, from: number) => text.slice(from, from + 300);
const portLength = (text: string) => /^\d{0,5}/.exec(text)![0].length;

function isStrongHost(host: string): boolean {
  if (!host.includes(".")) return /^localhost$/i.test(host);
  if (IPV4.test(host)) return true;
  if (!HOST_SIGNS.test(host)) return false;
  const labels = host.split(".");
  return LAST_LABEL.test(labels.at(-1)!) && labels.every((label) => /^\w(?:[\w-]*\w)?$/.test(label));
}

const [BLANK, CORE, OPENS, CLOSES] = [1, 2, 4, 8];
const KINDS = Array.from({ length: 128 }, (_, code) => {
  const sign = String.fromCharCode(code);
  if (/[ \t-\r]/.test(sign)) return BLANK;
  if (/[\w/:%&=+~#.?@-]/.test(sign)) return CORE;
  return (/[("'[<{]/.test(sign) ? OPENS : 0) + (/[)"'>\]},;!]/.test(sign) ? CLOSES : 0);
});

function isOrdinary(text: string): boolean {
  let inWord = false;
  let closed = false;
  for (let i = 0; i < text.length; i += 1) {
    const kind = KINDS[text.charCodeAt(i)] ?? 0;
    if (kind === BLANK) {
      inWord = false;
      closed = false;
    } else if (kind === CORE) {
      if (closed) return false;
      inWord = true;
    } else if (inWord || closed || !(kind & OPENS)) {
      if (!(kind & CLOSES)) return false;
      closed = true;
    }
  }
  return true;
}

function isProse(whole: string, least: number): boolean {
  const text = whole.slice(-JUDGED);
  const words = text.split(/\s+/).filter(Boolean);
  if (words.length < least || text.length > 16 * words.length) return false;
  const odd = words.filter((word) => !isOrdinary(word)).length;
  const plain = words.filter((word) => PLAIN_WORD.test(word)).length;
  return plain * 5 >= words.length * 2 && (odd === 0 || (words.length > PROSE_WORDS && odd * 7 < words.length));
}

function isSpoken(text: string): boolean {
  const words = text.trim().split(/ +/);
  return words.length > 3 && isProse(text, 4) && words.filter((word) => SPOKEN_WORD.test(word)).length * 2 >= words.length;
}

const isPlace = (after: string) => MAIL_HOST.test(after) || RELEASE.test(after);

const isMail = (before: string, after: string) => MAIL_BEFORE.test(before.slice(-300)) && isPlace(after);


function nextOf(text: string, shape: RegExp): (from: number) => number {
  let [asked, found] = [0, -1];
  return (from) => {
    if (from < asked || from > found) [asked, found] = [from, endOf(text, from, shape)];
    return found;
  };
}

type Judge = (from: number, to: number) => boolean;

function farOnce(judge: Judge, far = JUDGED): Judge {
  const known = new Map<number, boolean>();
  return (from, to) => {
    if (to - from < far) return judge(from, to);
    const seen = known.get(to);
    if (seen !== undefined) return seen;
    const is = judge(from, to);
    known.set(to, is);
    return is;
  };
}

function lazy<T>(make: () => T): () => T {
  let made: T | undefined;
  return () => (made ??= make());
}

const kindAt = (text: string, at: number) => KINDS[text.charCodeAt(at)] ?? 0;
const isLetter = (code: number) => (code | 32) >= 97 && (code | 32) <= 122;

function plainPart(text: string, from: number): { first: number; last: number; end: number } {
  let first = from;
  while (kindAt(text, first) & OPENS) first += 1;
  let last = first;
  while (isLetter(text.charCodeAt(last))) last += 1;
  let end = last;
  while (end > first && (kindAt(text, end) & CLOSES || /[:.?]/.test(text[end] ?? ""))) end += 1;
  return { first, last, end };
}

function wordsOf(text: string, firstOdd: (from: number) => number) {
  const words = Array.from(text.matchAll(/\S+/g), ({ index, 0: word }) => ({ from: index, to: index + word.length, ...plainPart(text, index) }));
  const starts = new Int32Array(text.length + 1);
  const sums = { odd: new Int32Array(words.length + 1), plain: new Int32Array(words.length + 1), long: new Int32Array(words.length + 1) };
  const isPlain = ({ first, end }: { first: number; end: number }, to: number) => to > first && to <= end;
  const isLong = (word: { first: number; last: number; end: number }, to: number) => isPlain(word, to) && Math.min(word.last, to) - word.first > 2;
  words.forEach((word, i) => {
    starts.fill(i + 1, word.from + 1, (words[i + 1]?.from ?? text.length) + 1);
    sums.odd[i + 1] = sums.odd[i]! + Number(firstOdd(word.from) < word.to);
    sums.plain[i + 1] = sums.plain[i]! + Number(isPlain(word, word.to));
    sums.long[i + 1] = sums.long[i]! + Number(isLong(word, word.to));
  });
  return (from: number, to: number) => {
    let first = starts[from]!;
    if (first > 0 && words[first - 1]!.to > from) first -= 1;
    const last = starts[to]! - 1;
    const count = { words: Math.max(0, last - first + 1), odd: 0, plain: 0, long: 0 };
    if (last > first + 1) for (const key of ["odd", "plain", "long"] as const) count[key] = sums[key][last]! - sums[key][first + 1]!;
    for (let i = first; i <= last; i = i === last ? last + 1 : last) {
      const word = words[i]!;
      const start = Math.max(from, word.from);
      const end = Math.min(to, word.to);
      const part = start === word.from ? word : plainPart(text, start);
      count.odd += Number(firstOdd(start) < end);
      count.plain += Number(isPlain(part, end));
      count.long += Number(isLong(part, end));
    }
    return count;
  };
}

function termsOf(text: string, firstOddIn: (from: number) => number) {
  const places = new Int32Array(text.length + 1);
  let plain = "";
  let last = 0;
  const keep = (to: number) => {
    for (let i = last; i < to; i += 1) places[i] = plain.length + i - last;
    plain += text.slice(last, to);
  };
  for (const { index, 0: found } of text.matchAll(TEXT_ESCAPE)) {
    keep(index);
    places[index] = plain.length;
    plain += " ";
    last = index + found.length;
    places.fill(plain.length, index + 1, last);
  }
  keep(text.length);
  places[text.length] = plain.length;
  const firstOdd = plain === text ? firstOddIn : firstOddOf(plain);
  const sums = { terms: new Int32Array(plain.length + 1), letters: new Int32Array(plain.length + 1), long: new Int32Array(plain.length + 1) };
  for (const { index, 0: term } of plain.matchAll(/[A-Za-z0-9]+/g)) {
    if (term.length > JUDGED || !TERM.test(term)) continue;
    sums.terms[index + 1] = 1;
    sums.letters[index + 1] = term.length;
    sums.long[index + 1] = Number(term.length > 2);
  }
  for (const sum of Object.values(sums)) for (let i = 1; i < sum.length; i += 1) sum[i]! += sum[i - 1]!;
  const nextSplit = nextOf(plain, /[^A-Za-z0-9]/g);
  return (from: number, to: number, least: number) => {
    let start = from;
    while (start < to && /[*`]/.test(text[start]!)) start += 1;
    const [first, end] = [places[start]!, places[to]!];
    let terms = sums.terms[end]! - sums.terms[first]!;
    let letters = sums.letters[end]! - sums.letters[first]!;
    let long = sums.long[end]! - sums.long[first]!;
    if (first < end && /^[A-Za-z0-9]{2}/.test(plain.slice(first - 1, first + 1))) {
      const term = plain.slice(first, nextSplit(first));
      if (TERM.test(term)) {
        terms += 1;
        letters += term.length;
        long += Number(term.length > 2);
      }
    }
    return letters * 5 >= (end - first + Number(start > from)) * 2 && (least === 1 || long >= least) && (terms > 4 || (firstOdd(first) >= end && !(end > first && text[to] === "*" && kindAt(text, to - 1) === 0 && isBlank(text[to - 1]))));
  };
}

function lastBefore(found: { from: number; end: number }[]): (to: number) => number {
  let most = -1;
  const marks = found.map(({ from, end }) => {
    most = Math.max(most, from);
    return { from: most, end };
  });
  return (to) => {
    let [low, high] = [0, marks.length];
    while (low < high) {
      const middle = (low + high) >> 1;
      if (marks[middle]!.end <= to) low = middle + 1;
      else high = middle;
    }
    return marks[low - 1]?.from ?? -1;
  };
}

function valueBefore(text: string, quote: number): number {
  let at = quote - 1;
  while (text[at] === "\\") at -= 1;
  for (let ink = ""; at >= 0; at -= 1) {
    const sign = text[at]!;
    if (/["\]}]/.test(sign) && /[,}\]]/.test(ink)) return at;
    if (!isBlank(sign)) ink = sign;
  }
  return -1;
}

interface Place {
  after: string;
  hasPort: boolean;
  isMailHost: boolean;
  isRelease: boolean;
  isHost: boolean;
  isStrong: boolean;
  isClosed: boolean;
  isNamed: boolean;
  nameFrom: number;
  pairFrom: number;
  markupFrom: number;
  stackFrom: number;
}

function placeOf(text: string): (to: number) => Place {
  const known = lazy(() => new Array<Place | undefined>(text.length));
  const pairs = lazy(() => lastBefore(Array.from(text.matchAll(JSON_PAIR), ({ index, 0: pair }) => ({ from: valueBefore(text, index), end: index + pair.length }))));
  const nextClose = nextOf(text, />/g);
  const markups = lazy(() => lastBefore(Array.from(text.matchAll(MARKUP), ({ index, 0: markup }) => ({ from: index, end: index + markup.length }))));
  return (to) => {
    const seen = known()[to];
    if (seen) return seen;
    const after = clip(text, to + 1);
    const host = HOST_START.exec(after)?.[0];
    const isMailHost = MAIL_HOST.test(after);
    const isRelease = RELEASE.test(after);
    const least = Math.max(0, to - 300);
    let nameFrom = to;
    while (nameFrom > least && /[\w.%+-]/.test(text[nameFrom - 1]!)) nameFrom -= 1;
    const before = text.slice(least, to);
    const near = Math.max(0, to - JUDGED);
    const markupEnd = nextClose(near) < to ? MARKUP_END.exec(text.slice(near, to)) : null;
    const stack = STACK_PLACE.test(after) ? STACK_NAME.exec(before) : null;
    const hasPort = HOST_PORT.test(after);
    const place = {
      after,
      hasPort,
      isMailHost,
      isRelease,
      isHost: host !== undefined,
      isStrong: host !== undefined && isStrongHost(host),
      isClosed: hasPort || (host !== undefined && host.startsWith("[")),
      isNamed: nameFrom < to && (nameFrom === least || /[\s"'`=<>([:,;/]/.test(text[nameFrom - 1]!)),
      nameFrom,
      pairFrom: pairs()(to),
      markupFrom: Math.max(markups()(to), markupEnd ? near + markupEnd.index : -1),
      stackFrom: stack ? least + stack.index : -1,
    };
    known()[to] = place;
    return place;
  };
}

function firstOddOf(text: string): (from: number) => number {
  const known = new Map<number, number>();
  const nextNoCore = nextOf(text, /[^\w/:%&=+~#.?@-]/g);
  let [since, odd] = [0, -1];
  return (from) => {
    const start = KINDS[text.charCodeAt(from)] === CORE ? nextNoCore(from) - 1 : from;
    const seen = known.get(start);
    if (seen !== undefined) return seen;
    let blank = -1;
    let inWord = false;
    let closed = false;
    let i = start;
    for (; i < text.length; i += 1) {
      const kind = KINDS[text.charCodeAt(i)] ?? 0;
      if (kind === BLANK) {
        if (blank < 0) blank = i;
        if (since <= i && i <= odd) {
          i = odd;
          break;
        }
        inWord = false;
        closed = false;
      } else if (kind === CORE) {
        if (closed) break;
        inWord = true;
      } else if (inWord || closed || !(kind & OPENS)) {
        if (!(kind & CLOSES)) break;
        closed = true;
      }
    }
    if (blank >= 0) [since, odd] = [blank, i];
    known.set(start, i);
    return i;
  };
}

function mailInJsonOf(text: string, firstOdd: (from: number) => number): (from: number, to: number, after?: string) => boolean {
  const nextSplit = nextOf(text, /[\s"']/g);
  const nextInk = nextOf(text, /\S/g);
  const nextLine = nextOf(text, /[\n\r\u2028\u2029]/g);
  const nextPart = nextOf(text, /[^\\"'{}[\],: ]/g);
  const quotes = new Map<number, number>();
  let [since, odd] = [0, -1];
  const quoteBefore = (to: number, after: string) => {
    let at = to - 1;
    while (at >= 0 && /[\w.%+-]/.test(text[at]!)) at -= 1;
    return at >= 0 && at < to - 1 && /["']/.test(text[at]!) && isPlace(after) ? at : -1;
  };
  const firstOddPart = (quote: number) => {
    if (since <= quote && quote <= odd) return odd;
    const joints = new RegExp(JSON_JOINT);
    joints.lastIndex = quote;
    joints.exec(text);
    for (let from = joints.lastIndex; ; from = joints.lastIndex) {
      const end = joints.exec(text)?.index ?? text.length;
      const start = nextPart(from);
      const found = start < end ? firstOdd(start) : end;
      if (found >= end && end < text.length) continue;
      [since, odd] = [quote, Math.min(found, text.length)];
      return odd;
    }
  };
  return (from, to, after = clip(text, to + 1)) => {
    const last = quotes.get(to) ?? quoteBefore(to, after);
    quotes.set(to, last);
    const first = nextSplit(from);
    if (first >= last || text[first] !== text[last]) return false;
    const value = nextInk(first + 1) + 1;
    if (value > last || !/[,:}\])>]/.test(text[value - 1]!)) return false;
    let end = last;
    while (end > value && last - end <= 16 && text[end - 1] === "\\") end -= 1;
    if (last - end > 16 || (end > value && (!/[\s:,[{(]/.test(text[end - 1]!) || nextLine(value) < end - 1))) return false;
    let head = first;
    while (head > from && first - head < 16 && text[head - 1] === "\\") head -= 1;
    const start = nextPart(from);
    return (start >= head || firstOdd(start) >= head) && firstOddPart(first) >= to;
  };
}

function readerOf(text: string) {
  const firstOdd = firstOddOf(text);
  const nextBlank = nextOf(text, /\s/g);
  const nextInk = nextOf(text, /\S/g);
  const nextAt = nextOf(text, /@/g);
  const placeAt = placeOf(text);
  const words = lazy(() => wordsOf(text, firstOdd));
  const terms = lazy(() => termsOf(text, firstOdd));
  const readsAs = (least: number) =>
    farOnce((from, to) => (to - from > JUDGED ? readsAsText(text.slice(from, to), least) : terms()(from, to, least)), JUDGED + 1);
  const isText = readsAs(1);
  const isNamed = (from: number, to: number) => {
    const place = placeAt(to);
    return from < to && (from >= place.nameFrom || place.isNamed);
  };
  const isMail: Judge = (from, to) => isNamed(from, to) && (placeAt(to).isMailHost || placeAt(to).isRelease);
  const proseOf = (least: number) =>
    farOnce((from, to) => {
      if (to - from > JUDGED) return isProse(text.slice(from, to), least);
      const count = words()(from, to);
      if (count.words < least || to - from > 16 * count.words) return false;
      return count.plain * 5 >= count.words * 2 && (count.odd === 0 || (count.words > PROSE_WORDS && count.odd * 7 < count.words));
    }, JUDGED + 1);
  return {
    text,
    nextBlank,
    nextLoose: nextOf(text, /[\s"]/g),
    nextEnd: nextOf(text, AUTHORITY_END),
    nextBreak: nextOf(text, /[\r\n]/g),
    nextSign: (from: number) => {
      const at = nextAt(from);
      return at < text.length && at < from + LONGEST_SIGN_IN ? at : -1;
    },
    placeAt,
    isMail,
    isOrdinary: (from: number, to: number) => firstOdd(from) >= to,
    isMailInJson: mailInJsonOf(text, firstOdd),
    isWritten: farOnce((from, to) => {
      const { pairFrom, markupFrom, isClosed, isStrong } = placeAt(to);
      if (to - from > JUDGED) return isWritten(text.slice(from, to), clip(text, to + 1));
      if (from <= pairFrom || (from <= markupFrom && isMail(from, to))) return true;
      if (to - from >= HIDDEN.length && text.startsWith(HIDDEN, to - HIDDEN.length)) return isText(from, to - HIDDEN.length);
      return !isClosed && (!isStrong || isMail(from, to)) && isText(from, to);
    }, JUDGED + HIDDEN.length),
    isText: readsAs(PROSE_WORDS + 1),
    isLongText: readsAs(5),
    isProse: proseOf(PROSE_WORDS + 1),
    isShortProse: proseOf(3),
    isLines: farOnce((from, to) => {
      const count = words()(Math.max(from, to - JUDGED), to);
      return count.words > 2 && count.long * 2 >= count.words;
    }, JUDGED),
    isOther: (from: number, to: number) => isMail(from, to) || text[to - 1] === "/" || isBlank(text[to - 1]),
    isStackLine: (from: number, to: number) => from <= placeAt(to).stackFrom,
    hasWords: (from: number, to: number) => nextInk(nextBlank(nextInk(nextBlank(nextInk(from))))) < to,
  };
}

type Reader = ReturnType<typeof readerOf>;

function isHostWithPort(host: string, reader: Reader, from: number, at: number, isStrict: boolean): boolean {
  const { text } = reader;
  const digits = portLength(text.slice(from, from + 5 < at ? from + 5 : at));
  const start = from + digits;
  const stretch = text.slice(start, at);
  if (!stretch) return false;
  if (reader.isStackLine(start, at)) return true;
  const { after, hasPort, isRelease, isMailHost } = reader.placeAt(at);
  const isStrong = isStrongHost(host);
  if (!isStrong && Number(text.slice(from, start)) > 65535) return false;
  if (reader.isMailInJson(start, at)) return digits > 0 || isStrong;
  if (!reader.isOrdinary(start, at)) {
    if (isStrong && reader.isProse(start, at)) return true;
    return reader.nextLoose(start) < at && reader.isWritten(start, at) && (isStrong || (digits > 0 && reader.isText(start, at)));
  }
  const isPath = /^[/?#]/.test(stretch);
  if (reader.nextBlank(start) >= at) {
    if (!isPath) return false;
    if (isStrong && hasPort) return false;
    if (isStrong && !isStrict) return true;
    return digits > 0 && ((isRelease && (isStrong || !after.startsWith("sha"))) || (isStrong && SCOPED.test(stretch.slice(-20))) || (isMailHost && MAIL_QUERY.test(stretch)));
  }
  if (!isBlank(stretch[0]) && !isPath && !LINE_NUMBER.test(stretch) && !isBlank(stretch[1])) return false;
  return isStrong ? reader.isShortProse(start, at) && reader.isOther(start, at) : reader.isProse(start, at);
}

function isEnd(reader: Reader, from: number, to: number): boolean {
  const stretch = reader.text.slice(from, to);
  const host = HOST_START.exec(stretch)?.[0] ?? "";
  const [name = "", port] = host.split(":", 2);
  if (host.length < 2 || (port === undefined && !isStrongHost(name) && !PLAIN_WORD.test(name))) return false;
  const next = NEXT_OPENER.exec(stretch);
  if (next && isOrdinary(stretch.slice(0, next.index).replace(/["'\\]/g, ""))) return true;
  if (/["']/.test(stretch) && reader.isMailInJson(from, to)) return true;
  if (stretch.includes(" ") && reader.isMail(from, to) && isSpoken(stretch)) return true;
  return stretch.length > 2 * PROSE_WORDS && (reader.isProse(from, to) || (reader.isLongText(from, to) && reader.isWritten(from, to)));
}

function signInFrom(reader: Reader, first: number): { last: number; isMixed: boolean } {
  let last = first;
  let isMixed = false;
  for (;;) {
    const next = reader.nextSign(last + 1);
    if (next < 0) return { last, isMixed };
    if (isEnd(reader, last + 1, next)) return { last, isMixed };
    isMixed ||= /[\s/?#]/.test(reader.text.slice(last + 1, next));
    last = next;
  }
}

function isPort(text: string, from: number, at: number): boolean {
  const digits = portLength(text.slice(from, Math.min(at, from + 5)));
  return from + digits === at || !/\w/.test(text[from + digits]!);
}

const DOMAIN_USER = /^([\w-]+)\\[\w.-]+:/;
const AUTHORITY_END = /[\s/?#"<>`]|\\(?!u00)/gi;

function signInAfter(reader: Reader, from: number, isStrict: boolean): { last: number; isMixed: boolean } | null {
  const { text } = reader;
  let at = reader.nextSign(from);
  if (at < 0) return null;
  const user = text.slice(from, at);
  const domain = DOMAIN_USER.exec(user);
  const skip = domain && !isStrongHost(domain[1]!) ? domain[0].length - 1 : 0;
  const found = reader.nextEnd(from + skip);
  const end = found < at ? found - from : -1;
  const colonAt = (end < 0 ? user : user.slice(0, end)).indexOf(":");
  const colon = colonAt < 0 ? -1 : from + colonAt;
  if (end >= 0) at = -1;
  if (at < 0) {
    if (colon < 0 || /['[]/.test(text.slice(from, colon))) return null;
    at = reader.nextSign(colon + 1);
    if (at < 0 || (text.startsWith("//", colon + 1) && NEXT_LINK.test(text.slice(from, colon)))) return null;
    const isOther = isPort(text, colon + 1, at)
      ? isHostWithPort(text.slice(from, colon).replace(/(?<![)\]}*,;])[)\]}*,;]+$/, ""), reader, colon + 1, at, isStrict)
      : reader.isProse(colon + 1, at);
    if (isOther) return null;
  }
  return signInFrom(reader, at);
}

function endOf(text: string, from: number, end: RegExp): number {
  end.lastIndex = from;
  return end.exec(text)?.index ?? text.length;
}
const tokenEnd = (text: string, from: number) => endOf(text, from, /[\s"'`<>()]/g);

function wordEnd(text: string, from: number): number {
  const end = endOf(text, from, /\s/g);
  const joint = CLOSING.exec(text.slice(from, end));
  return joint ? from + joint.index : end;
}

function eachString(text: string, clean: (part: string) => string): string {
  return text.replace(JSON_TEXT, (quoted) => {
    const plain = JSON.parse(quoted) as string;
    const hidden = clean(plain);
    return hidden === plain ? quoted : JSON.stringify(hidden);
  });
}

function isJson(text: string): boolean {
  if (!/^\s*[{["]/.test(text)) return false;
  try {
    JSON.parse(text);
    return true;
  } catch {
    return false;
  }
}

function orWithheld<T>(clean: () => T, withheld: string): T {
  try {
    return clean();
  } catch {
    return withheld as T;
  }
}

export function maskAddress(text: string): string;
export function maskAddress(text: string | null): string | null;
export function maskAddress(text: string | undefined): string | undefined;
export function maskAddress(text: string | null | undefined): string | null | undefined {
  return text ? orWithheld(() => textAfter(OPENER, text, false), UNCLEANED) : text;
}

function textAfter(shape: RegExp, text: string, isStrict: boolean): string {
  if (!text.includes("@") || !text.includes(":")) return text;
  if (isJson(text)) return eachString(text, (part) => textAfter(shape, part, isStrict));
  let out = "";
  let last = 0;
  const openers = new RegExp(shape);
  const reader = readerOf(text);
  for (let opener = openers.exec(text); opener; opener = openers.exec(text)) {
    const from = openers.lastIndex;
    const signIn = signInAfter(reader, from, isStrict);
    if (!signIn) continue;
    out += `${text.slice(last, from)}${HIDDEN}@`;
    last = signIn.last + 1;
    const end = wordEnd(text, last);
    if (signIn.isMixed || text.slice(last, end).includes("@")) last = end;
    openers.lastIndex = last;
  }
  return out + text.slice(last);
}

export function maskAddressesIn<T>(value: T): T {
  if (value === undefined || value === null) return value;
  return orWithheld(() => {
    const text = JSON.stringify(value);
    if (text === undefined || !text.includes("@")) return value;
    const masked = eachString(text, maskAddress);
    return masked === text ? value : (JSON.parse(masked) as T);
  }, UNREAD);
}

function bareSignIns(reader: Reader): Span[] {
  const { text } = reader;
  const found: Span[] = [];
  const signs = /[\s"'`<>()[\]{},;=@/|:]/g;
  const known: Known = { places: Array.from(text.matchAll(PLACES), (place) => place.index), marks: new Map() };
  let user = 0;
  let hidden = 0;
  for (let sign = signs.exec(text); sign; sign = signs.exec(text)) {
    const from = user;
    const next = sign.index + 1;
    user = next;
    if (sign[0] !== ":") continue;
    const address = text[from - 1] === "[" && IPV6.exec(text.slice(from, from + 60))?.[0];
    if (address) {
      user = from + address.length;
      signs.lastIndex = user;
      continue;
    }
    const before = text[from - 1] ?? " ";
    const name = text.slice(from, sign.index) || (before === "]" ? "localhost" : "");
    const first = reader.nextSign(next);
    if (first < 0) continue;
    const at = bareEnd(reader, name, before, next, first, known);
    if (at < 0 || (next <= hidden && reader.nextBlank(next) < at)) continue;
    const { last } = signInFrom(reader, at);
    if (hidden <= last) hidden = tokenEnd(text, last + 1);
    found.push([from, hidden]);
    signs.lastIndex = last + 1;
    user = last + 1;
  }
  return found;
}

function readsAsText(text: string, least = 1): boolean {
  const plain = text.slice(-JUDGED).replace(TEXT_ESCAPE, " ");
  const terms = plain.split(/[^A-Za-z0-9]+/).filter((term) => TERM.test(term));
  return terms.join("").length * 5 >= plain.length * 2 && (least === 1 || terms.filter((term) => term.length > 2).length >= least) && (terms.length > 4 || isOrdinary(plain));
}

function isWritten(before: string, after: string): boolean {
  const end = before.slice(-JUDGED);
  if (end.search(JSON_PAIR) >= 0 || ((MARKUP_END.test(end) || end.search(MARKUP) >= 0) && isMail(before, after))) return true;
  if (before.endsWith(HIDDEN)) return readsAsText(before.slice(0, -HIDDEN.length));
  const host = HOST_START.exec(after)?.[0] ?? "";
  if (HOST_PORT.test(after) || host.startsWith("[")) return false;
  return (!isStrongHost(host) || isMail(before, after)) && readsAsText(before);
}


function placeAfter(places: number[], at: number): number | undefined {
  let [low, high] = [0, places.length];
  while (low < high) {
    const middle = (low + high) >> 1;
    if (places[middle]! > at) high = middle;
    else low = middle + 1;
  }
  return places[low];
}

interface Mark {
  isPackage: boolean;
  isStop: boolean;
  isHost: boolean;
  isApart: boolean;
  next: number | undefined;
}

interface Known {
  places: number[];
  marks: Map<number, Mark>;
}

function markAt(reader: Reader, at: number, { places, marks }: Known): Mark {
  const seen = marks.get(at);
  if (seen) return seen;
  const { text } = reader;
  const { after, isHost, isRelease, isNamed, stackFrom } = reader.placeAt(at);
  const before = text.slice(Math.max(0, at - 300), at);
  const isPackage = (isRelease && isNamed) || SCOPED.test(before.slice(-20));
  const next = placeAfter(places, at);
  const mark: Mark = {
    isPackage,
    isStop: stackFrom >= 0 || (AT_RULE.test(after) && /[\s{};>]$/.test(before)),
    isHost: isHost || before.endsWith(HIDDEN),
    isApart: isPackage && next !== undefined && /\s/.test(text.slice(at, Math.min(next, at + LONGEST_LOOSE))),
    next,
  };
  marks.set(at, mark);
  return mark;
}

function bareEnd(reader: Reader, user: string, before: string, from: number, first: number, known: Known): number {
  const { text } = reader;
  let at = first;
  if (text.startsWith("//", from) || PACKAGES.test(user)) return -1;
  if (!user && /["']/.test(before) && JSON_KEY_END.test(clip(text, from))) return -1;
  if (/^[A-Za-z]$/.test(user) && text[from] === "\\") return -1;
  if (isBlank(text[from]) || (/\d/.test(text[from - 2] ?? "") && TIMESTAMP.test(text.slice(Math.max(0, from - 40), from - 1)))) return -1;
  const loose = reader.nextLoose(from);
  let mails = 0;
  for (let signs = 1; ; signs += 1) {
    const mark = markAt(reader, at, known);
    if (mark.isStop) return -1;
    if (!mark.isPackage && loose >= at) break;
    if (!mark.isPackage && mark.isHost) {
      if (!reader.isWritten(from, at)) break;
      mails += 1;
    }
    const { next } = mark;
    const end = from + LONGEST_LOOSE;
    if (next === undefined || next >= end || (next === end - 1 && text[next - 1] !== "*") || mails === MOST_MAILS || signs === MOST_SIGNS || mark.isApart) return -1;
    at = next;
  }
  const password = text.slice(from, at);
  const { hasPort, isMailHost } = reader.placeAt(at);
  const hasBlank = reader.nextBlank(from) < at;
  if (!user && hasBlank && !hasPort) return -1;
  if (isMailHost && MAIL_LABEL.test(user) && MAIL_NAME.test(password)) return -1;
  const clock = CLOCK_START.test(user) && CLOCK_END.exec(password)?.[0];
  if (clock) {
    const left = from + clock.length;
    if (left === at || (!/\w/.test(text[left]!) && reader.isOrdinary(left, at) && (isMailHost || reader.hasWords(left, at)))) return -1;
  }
  if (reader.isMailInJson(from, at)) return -1;
  if (/^\d/.test(password) && isPort(text, from, at) && isHostWithPort(user, reader, from, at, true)) return -1;
  if (!hasBlank) return at;
  if (reader.isProse(from, at)) return -1;
  return !hasPort && reader.nextBreak(from) < at && reader.isOrdinary(from, at) && reader.isLines(from, at) ? -1 : at;
}

function holdsPair(code: string): boolean {
  const plain = code.replace(/=+$/, "").replaceAll("-", "+").replaceAll("_", "/");
  try {
    const text = atob(plain.length % 4 === 1 ? plain.slice(0, -1) : plain);
    const colon = text.indexOf(":");
    return colon < 0 ? plain.length >= 24 && /[0-9+/]/.test(plain) : [...text.slice(0, colon)].every((sign) => sign >= " ");
  } catch {
    return false;
  }
}

function headerEnd(name: string, value: string, before: string): number {
  const lone = LONE_TOKEN.exec(value);
  if (lone) return lone[0].length;
  if (NO_VALUE.test(value)) return 0;
  const mark = QUOTE_AT_END.exec(name)?.[0] ?? QUOTE_AT_END.exec(before)?.[0] ?? (name.endsWith("[") ? "]" : "");
  for (let from = 0; mark; ) {
    const at = value.indexOf(mark, from);
    if (at < 0) break;
    if (at === 0 || value[at - 1] !== "\\") return at;
    from = at + mark.length;
  }
  return value.length;
}

function headersIn(text: string): Span[] {
  const found: Span[] = [];
  const headers = new RegExp(HEADER);
  let [lineEnd, equals] = [-1, -1];
  for (let part = headers.exec(text); part; part = headers.exec(text)) {
    const name = part[1]!;
    const from = part.index + name.length;
    if (lineEnd < from) lineEnd = endOf(text, from, /[\r\n]/g);
    if (equals < from) equals = endOf(text, from, /=/g);
    const value = text.slice(from, lineEnd);
    headers.lastIndex = from;
    if (value.startsWith(HIDDEN) || (equals >= lineEnd && /cookie/i.test(name))) continue;
    const end = headerEnd(name, value, text.slice(Math.max(0, part.index - 9), part.index));
    if (end <= 0) continue;
    found.push([from, from + end, HIDDEN]);
    headers.lastIndex = from + end;
  }
  const lone = (shape: RegExp, isSecret: (token: string) => boolean) => {
    for (const { index, 1: name = "", 2: token = "" } of text.matchAll(shape)) {
      if (isSecret(token)) found.push([index + name.length, index + name.length + token.length, HIDDEN]);
    }
  };
  lone(BASIC, holdsPair);
  lone(BEARER, (token) => token.length >= 20 || /[0-9]/.test(token) || /[A-Z]/.test(token.slice(1)));
  return found;
}

function spansOf(shape: RegExp, text: string, isOne: (part: RegExpExecArray) => boolean): Span[] {
  const out: Span[] = [];
  for (let from = 0; ; ) {
    const part = shape.exec(text.slice(from));
    if (!part) return out;
    if (isOne(part)) out.push([from + part.index, from + part.index + part[0].length]);
    from += part.index + part[1]!.length;
  }
}

function signInsIn(text: string): Span[] {
  const found = headersIn(text);
  if (text.includes("@")) {
    const openers = new RegExp(OPENER);
    const reader = readerOf(text);
    let end = 0;
    for (let opener = openers.exec(text); opener; opener = openers.exec(text)) {
      const from = openers.lastIndex;
      const signIn = signInAfter(reader, from, true);
      if (!signIn) continue;
      if (text.slice(from, signIn.last) === HIDDEN) {
        openers.lastIndex = signIn.last;
        continue;
      }
      if (end <= signIn.last) end = tokenEnd(text, signIn.last + 1);
      found.push([opener.index, end]);
      openers.lastIndex = signIn.last + 1;
    }
    found.push(...bareSignIns(reader));
    for (const match of text.matchAll(USER_ONLY)) found.push([match.index + match[1]!.length, match.index + match[0].length]);
  }
  if (text.includes("/")) {
    found.push(...spansOf(CUT_SHORT, text, (part) => !CUT_PORT.test(part[2]!)));
    found.push(...spansOf(CUT_AT_END, text, (part) => !START_PORT.test(part[2]!) && !CLOSING.test(part[2]!)));
    found.push(...spansOf(CUT_ESCAPE, text, () => true));
  }
  return found;
}

function meaningOf([, wide, percent, unicode, hex, kept, entityHex, entity, name]: RegExpMatchArray): string {
  if (kept) return kept;
  if (name) return ENTITIES[name.toLowerCase()] ?? "";
  const code = entity ? Number.parseInt(entity, 10) : Number.parseInt(wide ?? percent ?? unicode ?? hex ?? entityHex ?? "", 16);
  return code >= 0x20 && code <= 0x7e ? String.fromCharCode(code) : "";
}

function decoded({ text, spans }: View): View | null {
  const at = (i: number): Span => (spans ? spans[i]! : [i, i + 1]);
  const next: Span[] = [];
  let out = "";
  let last = 0;
  const keep = (to: number) => {
    out += text.slice(last, to);
    for (let i = last; i < to; i += 1) next.push(at(i));
  };
  for (const match of text.matchAll(ESCAPE)) {
    const plain = meaningOf(match);
    if (!plain || (match[0].startsWith("&") && !match[0].endsWith(";") && /[\\%&]/.test(text[match.index + match[0].length] ?? ""))) continue;
    keep(match.index);
    out += plain;
    last = match.index + match[0].length;
    next.push([at(match.index)[0], at(last - 1)[1]]);
  }
  if (last === 0) return null;
  keep(text.length);
  return { text: out, spans: next };
}

function hideSpans(text: string, found: Span[]): string {
  let out = "";
  let last = 0;
  let open: [number, number, string] | null = null;
  const close = () => {
    if (!open) return;
    out += text.slice(last, open[0]) + open[2];
    last = open[1];
  };
  for (const [from, to, by = HIDDEN_ADDRESS] of found.sort((a, b) => a[0] - b[0])) {
    if (open && from <= open[1]) {
      open[1] = Math.max(open[1], to);
      if (by === HIDDEN_ADDRESS) open[2] = by;
      continue;
    }
    close();
    open = [from, to, by];
  }
  close();
  return out + text.slice(last);
}

export function hideSignIns(text: string): string {
  return signInHider()(text);
}

export function signInHider(): (text: string) => string {
  const budget = { left: 4 * LONGEST_TEXT };
  return (text) => orWithheld(() => hideSecretAddresses(hideKnownSignIns(text, budget), HIDDEN), UNCLEANED);
}

function hideKnownSignIns(text: string, budget: { left: number }): string {
  if (!/[:%&\\=]|\/\//.test(text) && !SCHEME_NAME.test(text)) return text;
  if (text.length > Math.min(LONGEST_TEXT, budget.left)) return TOO_LONG;
  budget.left -= text.length;
  const masked = textAfter(FULL_OPENER, text, true).replace(LOOSE_MASK, (whole, slashes: string) => (slashes === "//" ? whole : HIDDEN_ADDRESS));
  const found = signInsIn(masked);
  let view = decoded({ text: masked, spans: null });
  let read = masked.length;
  for (let round = 0; view; round += 1) {
    const { text: plain, spans } = view;
    read += plain.length;
    if (round === MOST_ROUNDS || read > MOST_READ) return TOO_DEEP;
    if (plain.length > budget.left) return TOO_LONG;
    budget.left -= plain.length;
    for (const [from, to, by] of signInsIn(plain)) found.push([spans![from]![0], spans![to - 1]![1], by]);
    view = decoded(view);
  }
  return hideSpans(masked, found);
}

export function hideSignInsIn<T>(value: T): T {
  return orWithheld(() => hideKnownSignInsIn(value), UNREAD);
}

function hideKnownSignInsIn<T>(value: T): T {
  const text = JSON.stringify(value);
  if (text === undefined) return value;
  let isChanged = false;
  const hidden = JSON.parse(text, (key, part: unknown) => {
    if ((SECRET_KEY.test(key) || (typeof part === "string" && isPagerKey(key, part))) && part !== null && part !== "" && part !== HIDDEN) {
      isChanged = true;
      return HIDDEN;
    }
    if (typeof part !== "string") return part;
    const clean = hideSignIns(part);
    isChanged ||= clean !== part;
    return clean;
  }) as T;
  return isChanged ? hidden : value;
}

const SLASH = String.raw`(?:\\{0,16}/|%(?:25){0,8}2f|\\{1,16}u002f|&#x2f;|&#47;|&sol;){1,3}`;
const ADDRESS_PORT = String.raw`\.?(?:(?::|%(?:25){0,8}3a|&#x3a;|&#58;|&colon;)\d{1,5})?`;
const ENCODED_EQUALS = String.raw`%(?:25){0,8}3d|\\{1,16}u003d|&#x3d;|&#61;|&equals;`;
const ENCODED_COLON = `%(?:25){0,8}3a|&#x3a;|&#58;|&colon;`;
const ENCODED_QUOTE = `(?:%(?:25){0,8}5c){0,8}%(?:25){0,8}2[27]`;
const ANY_QUOTE = String.raw`(?:\\{0,16}["']|${ENCODED_QUOTE}|&quot;|&#34;|&#x22;)`;
const ANY_BLANK = String.raw`(?:[ \t+]|%(?:25){0,8}20){0,4}`;
const QUERY_START = String.raw`(?:[?&;#]|%(?:25){0,8}(?:3f|26|23)|\\{1,16}u00(?:3f|26|23))`;
const ADDRESS_HEADS = [
  String.raw`hooks\.slack(?:-gov)?\.com{P}{S}(?:(?:services|workflows|triggers|actions|commands|app){S})?`,
  String.raw`discord(?:app)?\.com{P}{S}api{S}(?:v\d{1,2}{S})?(?:webhooks|interactions){S}`,
  String.raw`webhook\.office(?:365)?\.com{P}{S}(?:webhook(?:b\d)?{S})?`,
  String.raw`office(?:365)?\.com{P}{S}webhook(?:b\d)?{S}`,
  String.raw`powerplatform\.(?:com|microsoft\.us|partner\.microsoftonline\.cn){P}{S}`,
  String.raw`appsplatform\.us{P}{S}`,
  String.raw`logic\.azure\.(?:com|us|cn){P}{S}`,
  String.raw`chat\.googleapis\.com{P}{S}v\d{S}spaces{S}`,
  String.raw`firehydrant\.com{P}{S}v\d{S}process{S}`,
  String.raw`ntfy\.sh{P}{S}`,
  String.raw`hooks\.zapier\.com{P}{S}hooks{S}(?:catch|standard){S}`,
  String.raw`fcm\.googleapis\.com{P}{S}(?:fcm{S}send|wp){S}`,
  String.raw`push\.services\.mozilla\.com{P}{S}(?:wpush{S}(?:v\d{S})?)?`,
  String.raw`web\.push\.apple\.com{P}{S}`,
  String.raw`notify\.windows\.com{P}{S}(?:w{S})?`,
  String.raw`(api\.telegram\.org{P}{S}(?:file{S})?bot)`,
  String.raw`services{S}T[a-z]{0,10}\d[a-z0-9]{2,12}{S}B[a-z0-9]{4,14}{S}`,
  String.raw`webhooks{S}(?:\d{15,21}|(\[[a-z]{2,10}\])){S}`,
  `({S}hooks{S})`,
]
  .join("|")
  .replaceAll("{S}", SLASH)
  .replaceAll("{P}", ADDRESS_PORT);
const ADDRESS_HEAD = new RegExp(ADDRESS_HEADS, "gi");
const PAGER_KEY = new RegExp(
  `(?:routing|integration)[_ .-]?key${ANY_QUOTE}?${ANY_BLANK}(?:=>|:=|[=:]|${ENCODED_EQUALS}|${ENCODED_COLON})${ANY_BLANK}${ANY_QUOTE}?`,
  "gi",
);
const PAGER_NAME = /(?:routing|integration)[_ .-]?key$/i;
const ENCODED_PAIR = new RegExp(`(?:${ENCODED_EQUALS})${ANY_QUOTE}?|${ENCODED_QUOTE}(?:${ENCODED_COLON})${ANY_BLANK}${ENCODED_QUOTE}`, "gi");
const PAIR_QUOTE = new RegExp(`${ANY_QUOTE}$`, "i");
const CODE_PARAMETER = new RegExp(`${QUERY_START}(?:code|grant)=`, "gi");
const ESCAPED_PAIR = /(?:%(?:25){0,8}(?:3f|26|23)|\\{1,16}u00(?:3f|26|23))([\w.[\]-]{1,64})=/gi;
const ENCODED_SIGN =
  /(?:%((?:25){0,8})([0-9a-f]{2})|\\{1,16}(?:u([0-9a-f]{4})|(\/))|&#x([0-9a-f]{1,6});|&#([0-9]{1,7});|&(amp|lt|gt|quot|apos|sol|colon|equals);)/iy;
const PLACEHOLDER = /(?:\[[a-z]{2,10}\]|<[a-z]{1,10}>)/y;
const ROUTE_WORD = /^[a-z]{1,12}(?:-[a-z]{1,12}){0,3}(?:[/?"\t\n\f\r ]|$)/;
const ADDRESS_WORDS = /hook|discord|services|office|powerplatform|appsplatform|logic\.azure|googleapis|firehydrant|ntfy|push|windows|telegram|routing|integration/i;
const VALUE_STOPS = "\"'`<>(){}[],;|\\^";
const QUOTE_STOPS = "\"'\\";
const SENTENCE_MARKS = ".:!?*";
const LONGEST_LOOK = 64;
const SHORTEST_CODE = 10;
const SHORTEST_KEY = 8;
const SURELY_KEY = 20;
const MATTERMOST_SIZE = 26;

interface Sign {
  code: number;
  size: number;
  level: number;
}

function matchHere(shape: RegExp, text: string, at: number): RegExpExecArray | null {
  shape.lastIndex = at;
  return shape.exec(text);
}

function signAt(text: string, at: number): Sign {
  const code = text.charCodeAt(at);
  const part = code === 37 || code === 38 || code === 92 ? matchHere(ENCODED_SIGN, text, at) : null;
  if (!part) return { code, size: 1, level: 0 };
  const [whole, deeper, percent, unicode, slash, entityHex, entity, name] = part;
  const size = whole.length;
  if (percent) return { code: Number.parseInt(percent, 16), size, level: 1 + deeper!.length / 2 };
  if (slash) return { code: 47, size, level: 0 };
  if (name) return { code: ENTITIES[name.toLowerCase()]!.charCodeAt(0), size, level: 0 };
  return { code: entity ? Number.parseInt(entity, 10) : Number.parseInt((unicode ?? entityHex)!, 16), size, level: 0 };
}

const isStop = (code: number) =>
  code <= 32 || (code < 128 ? VALUE_STOPS.includes(String.fromCharCode(code)) : code < 65536 && /\s/.test(String.fromCharCode(code)));

interface Reading {
  isParameter?: boolean;
  isSegment?: boolean;
  isQuoted?: boolean;
}

function secretEnd(text: string, from: number, level: number, how: Reading, most = text.length): number {
  let at = from;
  let hasQuery = false;
  while (at < most) {
    const sign = text[at];
    const hole = sign === "[" || sign === "<" ? matchHere(PLACEHOLDER, text, at) : null;
    if (hole) {
      at += hole[0].length;
      continue;
    }
    const next = signAt(text, at);
    if (how.isQuoted && next.level === level) {
      if (next.code < 128 && QUOTE_STOPS.includes(String.fromCharCode(next.code))) break;
    } else if (next.level <= level) {
      if (isStop(next.code)) break;
      if (next.code === 38 && (how.isParameter || !hasQuery || next.level < level)) break;
      if (next.code === 35 && how.isParameter) break;
    }
    if (how.isSegment && next.code === 47) break;
    hasQuery ||= next.code === 63;
    at += next.size;
  }
  if (how.isQuoted && level === 0 && at === text.length) return secretEnd(text, from, level, { isParameter: how.isParameter });
  while (at > from && SENTENCE_MARKS.includes(text[at - 1]!)) at -= 1;
  return at;
}

function levelOf(head: string): number {
  const at = head.lastIndexOf("%");
  return at < 0 ? 0 : signAt(head, at).level;
}

function isHidden(value: string): boolean {
  return value === "" || matchHere(PLACEHOLDER, value, 0)?.[0].length === value.length;
}

const isNameSign = (sign: string | undefined) => sign !== undefined && /[\w.[\]-]/.test(sign);

function lettersFrom(text: string, from: number): { end: number; digits: number } {
  let end = from;
  let digits = 0;
  for (; end < text.length && /[A-Za-z0-9]/.test(text[end]!); end += 1) if (/\d/.test(text[end]!)) digits += 1;
  return { end, digits };
}

const goesOn = (text: string, end: number) => /^(?:[-_]|\.\w)/.test(text.slice(end, end + 2));

function mattermostEnd(text: string, from: number): number {
  const { end, digits } = lettersFrom(text, from);
  const size = end - from;
  if (size < SHORTEST_KEY || size > MATTERMOST_SIZE || (digits === 0 && size < MATTERMOST_SIZE) || goesOn(text, end)) return from;
  const value = text.slice(from, end);
  return value === value.toLowerCase() || value === value.toUpperCase() ? end : from;
}

function pagerKeyEnd(text: string, from: number): number {
  const { end, digits } = lettersFrom(text, from);
  const size = end - from;
  return size < SHORTEST_KEY || (digits === 0 && size < SURELY_KEY) || goesOn(text, end) ? from : end;
}

function hideBehind(text: string, by: string, head: RegExp, endOf: (part: RegExpExecArray, from: number) => number): string {
  let out = "";
  let last = 0;
  head.lastIndex = 0;
  for (let part = head.exec(text); part; part = head.exec(text)) {
    const from = head.lastIndex;
    const end = endOf(part, from);
    if (end <= from || isHidden(text.slice(from, end))) {
      head.lastIndex = from;
      continue;
    }
    out += text.slice(last, from) + by;
    last = end;
    head.lastIndex = end;
  }
  return last === 0 ? text : out + text.slice(last);
}

export function hideSecretAddresses(text: string, by: string): string {
  return orWithheld(() => hideKnownAddresses(text, by), by);
}

function hideKnownAddresses(text: string, by: string): string {
  if (!ADDRESS_WORDS.test(text)) return text;
  const hidden = hideBehind(text, by, ADDRESS_HEAD, ([head, telegram, hole, hooks], from) => {
    if (hooks) return mattermostEnd(text, from);
    if (hole && ROUTE_WORD.test(text.slice(from, from + LONGEST_LOOK))) return from;
    return secretEnd(text, from, levelOf(head), { isSegment: telegram !== undefined });
  });
  return hideBehind(hidden, by, PAGER_KEY, (_, from) => pagerKeyEnd(hidden, from));
}

export function isPagerKey(name: string, value: string): boolean {
  return PAGER_NAME.test(name) && pagerKeyEnd(value, 0) > 0;
}

function nameBefore(text: string, at: number): string {
  let from = at;
  while (from > 0 && at - from < 64 && isNameSign(text[from - 1])) from -= 1;
  const name = text.slice(from, at);
  if (text[from - 1] === "%") return name.replace(/^(?:25)*/, "").slice(2);
  if (text[from - 1] === "\\") return name.slice(name.length >= 5 && name[0] === "u" ? 5 : 1);
  return name;
}

function isCodeAt(text: string, from: number, level: number): boolean {
  const value = text.slice(from, secretEnd(text, from, level, { isParameter: true }, Math.min(text.length, from + LONGEST_LOOK)));
  return value.length >= SHORTEST_CODE && /\d/.test(value) && /[A-Za-z_]/.test(value);
}

export function hideEncodedPairs(text: string, by: string, isSecret: (name: string) => boolean): string {
  return orWithheld(() => hideKnownPairs(text, by, isSecret), by);
}

function hideKnownPairs(text: string, by: string, isSecret: (name: string) => boolean): string {
  const hidden = hideBehind(text, by, ENCODED_PAIR, (part, from) => {
    const name = nameBefore(text, part.index);
    const level = levelOf(part[0]);
    if (!name || (!isSecret(name) && !(/^(?:code|grant)$/i.test(name) && isCodeAt(text, from, level)))) return from;
    return secretEnd(text, from, level, { isParameter: true, isQuoted: PAIR_QUOTE.test(part[0]) });
  });
  const paired = hideBehind(hidden, by, ESCAPED_PAIR, (part, from) => {
    const [head, name] = part;
    return isSecret(name!) ? secretEnd(hidden, from, levelOf(head), { isParameter: true }) : from;
  });
  return hideBehind(paired, by, CODE_PARAMETER, (part, from) => {
    const level = levelOf(part[0]);
    return isCodeAt(paired, from, level) ? secretEnd(paired, from, level, { isParameter: true }) : from;
  });
}
