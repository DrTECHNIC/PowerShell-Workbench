type AnsiSegment = {
  text: string;
  color?: string;
};

export type TabCompletionSession = {
  beforeToken: string;
  afterToken: string;
  matches: string[];
  index: number;
  expectedValue: string;
};

export function extractTokenAtCursor(
  input: string,
  cursorPos: number,
): { tokenStart: number; tokenEnd: number; token: string; isFirstToken: boolean } {
  const safeCursor = Math.max(0, Math.min(cursorPos, input.length));
  const before = input.slice(0, safeCursor);

  let quote: '"' | "'" | null = null;
  let inToken = false;
  let tokenStart = safeCursor;
  let completedTokens = 0;

  for (let i = 0; i < before.length; i++) {
    const ch = before[i];
    if (quote) {
      if (ch === quote) {
        quote = null;
      }
      continue;
    }

    if (/\s/.test(ch)) {
      if (inToken) {
        completedTokens += 1;
        inToken = false;
      }
      continue;
    }

    if (!inToken) {
      inToken = true;
      tokenStart = i;
    }

    if (ch === '"' || ch === "'") {
      quote = ch;
    }
  }

  if (!inToken) {
    tokenStart = safeCursor;
  }

  let tokenEnd = safeCursor;
  if (quote && input[safeCursor] === quote) {
    tokenEnd = safeCursor + 1;
  }

  return {
    tokenStart,
    tokenEnd,
    token: before.slice(tokenStart),
    isFirstToken: completedTokens === 0,
  };
}

export function parseAnsiSegments(input: string): AnsiSegment[] {
  const segments: AnsiSegment[] = [];
  const regex = /\x1B\[([0-9;]*)m|\x1B(?:[@-Z\\-_]|\[[0-?]*[ -/]*[@-~])/g;
  let lastIndex = 0;
  let currentColor: string | undefined;
  let match: RegExpExecArray | null;

  while ((match = regex.exec(input)) !== null) {
    if (match.index > lastIndex) {
      segments.push({ text: input.slice(lastIndex, match.index), color: currentColor });
    }
    const sgr = match[1];
    if (sgr !== undefined) {
      if (sgr === "" || sgr === "0" || sgr === "39") {
        currentColor = undefined;
      } else {
        const rgbMatch = sgr.match(/(?:^|;)38;2;(\d+);(\d+);(\d+)(?:;|$)/);
        if (rgbMatch) {
          currentColor = `rgb(${rgbMatch[1]}, ${rgbMatch[2]}, ${rgbMatch[3]})`;
        }
      }
    }
    lastIndex = regex.lastIndex;
  }

  if (lastIndex < input.length) {
    segments.push({ text: input.slice(lastIndex), color: currentColor });
  }
  return segments;
}

// Значения по умолчанию вычисляет PowerShell при запуске сценария.
