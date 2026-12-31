/* ============================================================
   一起听 · 共享歌词解析（TV 大屏 tv.js / 手机端 app.js / 单测共用）
   ------------------------------------------------------------
   数据模型（对齐 folia-major 的 Line/Word 分层）：
     line = { time, end, text, trans, words, credit }
     word = { text, start, end }        // 单位都是秒
   credit=true 是「作词/作曲/编曲」这类署名行：照常显示，但渲染层弱化处理。
   优先级：yrc（网易逐字）> 增强 LRC（行内 <mm:ss.xx>）> 普通 LRC。
   普通 LRC 逐行判断：一行带字标签就按逐字行处理，混排天然支持；
   无逐字数据时 words 为空，调用方按行级渲染，行为与旧版一致。
   ============================================================ */
(() => {
  // 行时间戳 mm:ss.xx / hh:mm:ss.xx，分隔符兼容 : 和 .
  function lyricTimeFromStamp(stamp) {
    const hourMatch = String(stamp).match(/^(\d{1,2}):(\d{1,2}):(\d{1,2})(?:[.:](\d{1,3}))?$/);
    if (hourMatch) return Number(hourMatch[1]) * 3600 + Number(hourMatch[2]) * 60 + Number(hourMatch[3]) + Number(`0.${hourMatch[4] || "0"}`);
    const minuteMatch = String(stamp).match(/^(\d{1,2}):(\d{1,2})(?:[.:](\d{1,3}))?$/);
    if (minuteMatch) return Number(minuteMatch[1]) * 60 + Number(minuteMatch[2]) + Number(`0.${minuteMatch[3] || "0"}`);
    return null;
  }

  // 网易 yrc 的行头和字标签都是毫秒整数：[17890,2810](17890,350,0)眼
  function msToSeconds(value) {
    const num = Number(value);
    return Number.isFinite(num) && num >= 0 ? num / 1000 : null;
  }

  /* 词曲/制作署名行会混在歌词轨里（网易把「作词: X」当第一句下发，每行隔 1 秒）。
     不再丢弃，只打 credit 标记交给渲染层弱化：署名照常滚出来，但不抢正文的戏。
     职衔后允许跟 0-6 个字的复合后缀（「和声编写」「制作助理」这类）再接冒号 */
  const LYRIC_CREDIT = /^(作词|作曲|编曲|词|曲|制作人|制作|监制|出品|发行|录音|混音|母带|和声|合声|吉他|贝斯|鼓|键盘|弦乐|统筹|策划|企划|文案|演唱|原唱|翻唱|配唱|人声|OP|SP|缩混|助理|工程|后期|伴奏|和音|改编|原曲|词曲|曲词|混音师?|录音师?|母带工程师?|贝斯师?|鼓师?)[^\n:：]{0,6}\s*[:：]/i;
  const LYRIC_CREDIT_EN = /^(lyrics?|music|composer|arranger|producer|produced|written|performed|vocals?|recording|mastering|programming|words|guitar|bass|drums|piano)\b[^:\n]{0,24}[:：]/i;

  function isCreditLine(line) {
    return LYRIC_CREDIT.test(line) || LYRIC_CREDIT_EN.test(line);
  }

  // 「歌名 - 歌手」这类标题行（歌名常带 Live/Remix 后缀，比较前先去掉括号）
  // 分隔符只认短横/间隔号：以前把空白也算分隔符，歌词「后来 我总算学会了如何去爱」
  // 因为歌名叫《后来》被整句当成标题行吞掉。
  function isTitleLine(line, title) {
    const cleanTitle = String(title || "").replace(/[（(][^)）]*[)）]/g, "").trim();
    if (!cleanTitle) return false;
    return line.startsWith(cleanTitle) && /^\s*[-–—·]/.test(line.slice(cleanTitle.length));
  }

  /* ---------------- LRC（行级 + 行内 <mm:ss.xx> 逐字标签混排） ----------------
     双语 LRC 里同一时间戳常叠着两行：第一行原文、第二行译文；
     独立译文轨（网易 tlyric / QQ trans）由 mergeTranslation 按时间戳贴回来。 */
  const WORD_TAG_RE = /<(\d{1,2}):(\d{1,2})(?:[.:](\d{1,3}))?>/g;

  function parseLrc(text, title) {
    const lines = [];
    const fallback = [];
    const byTime = new Map();

    function pushEntry(entry) {
      const key = entry.time.toFixed(2);
      const existing = byTime.get(key);
      if (!existing) {
        byTime.set(key, entry);
        lines.push(entry);
        return entry;
      }
      // 同戳第二行：原文不同、且还没认过译文时才收，避免重复行被当成翻译
      if (!existing.trans && !entry.words.length && entry.text !== existing.text) {
        existing.trans = entry.text;
      }
      return null;
    }

    for (const rawLine of String(text || "").replace(/^\uFEFF/, "").split(/\r?\n/)) {
      if (/^\s*\[(ti|ar|al|by|offset|length|re|ve|language|kana)\s*:/i.test(rawLine)) continue;
      const stamps = [...rawLine.matchAll(/\[([^\]]+)\]/g)]
        .map((match) => lyricTimeFromStamp(match[1]))
        .filter((time) => time !== null);
      const body = rawLine.replace(/\[[^\]]+\]/g, "");

      if (!stamps.length) {
        // 没有时间戳的行只能整段静态铺着（剥掉字标签残留再收）
        const plain = body.replace(/<[^>]*>/g, "").trim();
        if (plain && !isTitleLine(plain, title)) fallback.push(plain);
        continue;
      }

      // 行内字标签：<mm:ss.xx>字...（标签在前、字在后）。≥1 个就按逐字行处理
      const marks = [];
      WORD_TAG_RE.lastIndex = 0;
      let match;
      while ((match = WORD_TAG_RE.exec(body)) !== null) {
        marks.push({ start: match.index, index: match.index + match[0].length, time: Number(match[1]) * 60 + Number(match[2]) + Number(`0.${match[3] || "0"}`) });
      }

      if (marks.length) {
        const words = [];
        let fullText = "";
        // 第一个字标签之前的文字（增强 LRC 偶尔省略首字的标签）也别丢，按行起始时间算
        if (marks[0].start > 0) {
          const lead = body.slice(0, marks[0].start).replace(/<[^>]*>/g, "");
          if (lead) {
            fullText += lead;
            words.push({ text: lead, start: stamps[0], end: 0 });
          }
        }
        for (let index = 0; index < marks.length; index += 1) {
          const stop = index + 1 < marks.length ? marks[index + 1].start : body.length;
          const seg = body.slice(marks[index].index, stop).replace(/<[^>]*>/g, "");
          fullText += seg;
          words.push({ text: seg, start: marks[index].time, end: 0 });
        }
        const text0 = fullText.trim();
        if (!text0 || isTitleLine(text0, title)) continue;
        pushEntry({ time: stamps[0], end: 0, text: text0, trans: "", words, credit: isCreditLine(text0) });
        continue;
      }

      const line = body.trim();
      if (!line || isTitleLine(line, title)) continue;
      for (const time of stamps) pushEntry({ time, end: 0, text: line, trans: "", words: [], credit: isCreditLine(line) });
    }

    lines.sort((a, b) => a.time - b.time);
    // 补结束时间：行 end = 下一行开始（最后一行给 5 秒阅读时间，长间奏截断留给渲染层）；
    // 逐字行最后一字的 end 顺延到行尾
    for (let index = 0; index < lines.length; index += 1) {
      const line = lines[index];
      const nextTime = index + 1 < lines.length ? lines[index + 1].time : line.time + 5;
      line.end = nextTime;
      for (let wordIndex = 0; wordIndex < line.words.length; wordIndex += 1) {
        const word = line.words[wordIndex];
        word.end = wordIndex + 1 < line.words.length ? line.words[wordIndex + 1].start : nextTime;
      }
    }
    return { lines, fallback };
  }

  // 兼容旧调用名：增强 LRC 已并入 parseLrc 的逐行判断，行为一致
  const parseEnhancedLrc = parseLrc;

  /* ---------------- 网易 YRC（毫秒逐字） ----------------
     行头 [起始ms,行长ms]，字标签 (起始ms,字长ms,0)：[17890,2810](17890,350,0)眼
     字长已含每个字的结束时间，行 end 直接取行头时长，不需要事后估算。

     坑：纯空格也用字标签写，但时间给的是 (0,0,0) 哨兵值（如
     「(42835,439,0)Re(0,0,0) (43274,425,0)So」）。照着解析会得到
     start=0 的字，逐字游标一旦走到它就会以为要回到开头重置。
     这类零时长哨兵按「贴着前一个字结束」处理，视觉上空格不占时长。 */
  function parseYrc(text, title) {
    const lines = [];
    for (const rawLine of String(text || "").replace(/^\uFEFF/, "").split(/\r?\n/)) {
      const header = rawLine.match(/^\[(\d+),(\d+)\]/);
      if (!header) continue;
      const startTime = msToSeconds(header[1]);
      if (startTime === null) continue;
      const words = [];
      let fullText = "";
      // 先找出所有 (起始ms,字长ms,0) 标签，再把相邻标签之间的文字整段当字。
      // 以前用 /\((\d+),(\d+),\d+\)([^(\[]*)/g 取「标签后不含括号的连续文字」，
      // 歌词里一旦出现 (Yeah)、[音效] 这类普通括号，那一段就被截断吞掉了。
      const tagRe = /\((\d+),(\d+),\d+\)/g;
      const tags = [];
      let tagMatch;
      while ((tagMatch = tagRe.exec(rawLine)) !== null) {
        tags.push({
          start: tagMatch.index,
          index: tagMatch.index + tagMatch[0].length,
          rawStart: msToSeconds(tagMatch[1]),
          dur: msToSeconds(tagMatch[2]),
        });
      }
      for (let index = 0; index < tags.length; index += 1) {
        const tag = tags[index];
        const stop = index + 1 < tags.length ? tags[index + 1].start : rawLine.length;
        const seg = rawLine.slice(tag.index, stop);
        if (tag.rawStart === null || tag.dur === null || !seg) continue;
        fullText += seg;
        // 哨兵值：(0,0,0) 或任何绝对时间早于整行开头的标签都不可信
        const isSentinel = (tag.rawStart === 0 && tag.dur === 0) || tag.rawStart < startTime - 0.001;
        if (isSentinel) {
          // 贴到前一个字结束；行首的第一个哨兵才用行起始时间
          const anchor = words.length ? words[words.length - 1].end : startTime;
          words.push({ text: seg, start: anchor, end: anchor });
          continue;
        }
        words.push({ text: seg, start: tag.rawStart, end: tag.rawStart + tag.dur });
      }
      const text0 = fullText.trim();
      if (!text0) continue;
      if (isTitleLine(text0, title)) continue;
      const dur = msToSeconds(header[2]) || 0;
      lines.push({ time: startTime, end: startTime + dur, text: text0, trans: "", words, credit: isCreditLine(text0) });
    }
    return { lines: lines.sort((a, b) => a.time - b.time), fallback: [] };
  }

  /* ---------------- 译文轨 ----------------
     兼容两种格式：普通 LRC 的 [mm:ss.xx]，网易 ytlrc 的 [起始ms,行长ms]。 */
  function parseTransLines(text) {
    const trans = [];
    for (const rawLine of String(text || "").replace(/^\uFEFF/, "").split(/\r?\n/)) {
      // ytlrc 的译文也带 (起始ms,字长ms,0) 字标签，一并剥掉
      const body = rawLine.replace(/\[[^\]]+\]/g, "").replace(/\(\d+,\d+,\d+\)/g, "").trim();
      if (!body) continue;
      for (const match of rawLine.matchAll(/\[([^\]]+)\]/g)) {
        let time = null;
        if (/^\d+,\d+$/.test(match[1])) {
          time = msToSeconds(match[1].split(",")[0]);
        } else {
          time = lyricTimeFromStamp(match[1]);
        }
        if (time !== null) trans.push({ time, text: body });
      }
    }
    return trans;
  }

  // 译文轨和原文的时间戳常有 0.1~0.5 秒的错位，给 1.2 秒容差（原来 0.8 秒，
  // 实测「See You Again」这类歌越到后面漂得越多，大量行卡在 0.9~1.1 秒被漏掉）。
  // 每条译文只用一次：前奏那种连续几行原文会抢同一句译文，逐行「找最近」才稳。
  /* 文本归一化：行级轨和逐字轨常差在标点上（「without you, my friend」vs
     「without you my friend」）、弯引号和大小写，直接比字符串会漏掉一大片。 */
  const normalizeText = (text) => String(text || "")
    .replace(/[’‘`´]/g, "'")
    .replace(/[“”]/g, '"')
    .replace(/[\s\u3000]+/g, "")
    .replace(/[,.!?;:'"\-–—_~…、，。！？；：（）()\[\]【】《》<>]/g, "")
    .toLowerCase();
  /* 同一首歌里「同样一句原文」必然对应同一句译文：把已有译文按文本传播给
     所有同文行。副歌重复三次、译文轨只给一条的常见情况靠这一步补齐。 */
  function propagateTranslationByText(lines) {
    const byText = new Map();
    for (const line of lines) {
      const key = normalizeText(line.text);
      if (key && line.trans && !byText.has(key)) byText.set(key, line.trans);
    }
    if (!byText.size) return;
    for (const line of lines) {
      if (line.trans) continue;
      const hit = byText.get(normalizeText(line.text));
      if (hit) line.trans = hit;
    }
  }

  /* 把「源轨的译文」按原文文本映射到目标轨：
     译文轨是照着行级歌词生成的，而逐字轨（yrc）会把副歌拆得更碎、行数更多，
     时间戳对不齐。先让行级轨配好译文，再按文本贴给逐字行，覆盖率最高。 */
  function mapTranslationByText(targets, sources) {
    const byText = new Map();
    for (const line of sources) {
      const key = normalizeText(line.text);
      if (key && line.trans && !byText.has(key)) byText.set(key, line.trans);
    }
    if (!byText.size) return;
    for (const line of targets) {
      if (line.trans) continue;
      const hit = byText.get(normalizeText(line.text));
      if (hit) line.trans = hit;
    }
  }

  /* 逐字轨把行级轨的一整句拆成两三行时（「Damn, who knew?」/「All the planes…」），
     文本对不上、时间又都往回贴同一句。按行级轨的「时间窗」（本行起点到下一行起点）
     把该句译文发给窗口内的所有逐字行——分句不同，但确实是同一句歌。 */
  function mapTranslationBySpan(targets, sources) {
    // 窗口要用「全部行级轨」来划，只在命中行本身带译文时才发；
    // 否则未翻译的间奏行会继承上一句的译文。
    const rows = sources.filter((line) => !line.credit).sort((a, b) => a.time - b.time);
    if (!rows.length) return;
    for (const line of targets) {
      if (line.trans || line.credit) continue;
      let hit = null;
      for (const row of rows) {
        if (row.time <= line.time + 0.05) hit = row;
        else break;
      }
      if (hit && hit.trans) line.trans = hit.trans;
    }
  }

  function mergeTranslation(lines, transText) {
    if (!lines.length || !transText) return;
    const trans = parseTransLines(transText);
    if (!trans.length) return;

    const used = new Uint8Array(trans.length);
    for (const line of lines) {
      if (line.trans) continue;
      let best = -1;
      let bestDiff = 1.2;
      for (let index = 0; index < trans.length; index += 1) {
        if (used[index]) continue;
        // 纯音乐那种「译文和原文一模一样」的不算翻译
        if (trans[index].text === line.text) continue;
        const diff = Math.abs(trans[index].time - line.time);
        if (diff < bestDiff) { best = index; bestDiff = diff; }
      }
      if (best >= 0) {
        used[best] = 1;
        line.trans = trans[best].text;
      }
    }

    // 副歌、重复句：译文轨通常只给一份，但原文轨里同一句会重复出现多次。
    // 按「去空白后的原文」建索引，把已有译文贴给所有同文行（同文必同译）。
    propagateTranslationByText(lines);

    // 时间轴基本对不上（多半是从别的平台借来的译文轨）：宁可不显示，也不要一句错一句对
    const sung = lines.filter((line) => !line.credit && normalizeText(line.text));
    const pool = sung.length ? sung : lines;
    const filled = pool.reduce((sum, line) => sum + (line.trans ? 1 : 0), 0);
    if (pool.length >= 8 && filled < pool.length * 0.45) {
      for (const line of lines) line.trans = "";
    }
  }

  /* ---------------- 伪逐字兜底（对标 folia 的 estimatedLineTiming） ----------------
     拿不到逐字时间轴时，把行时长摊到字符上合成伪 words，让渲染层统一走逐字路径：
     - CJK 每字权重 1；连续拉丁/数字串按词合并，权重 1 + 0.15×长度（长词念得久）
     - 空格和标点不占时间：start=end=前一个字的结束，到点瞬间点亮
     - 实际扫字只占行的前 90% 时长，行尾留白不拖泥带水
     - 行后有长间奏时截断为 字数×0.5s+2s，避免填色在间奏里慢慢爬行 */
  function estimateWords(line) {
    const text = String(line.text || "");
    const span = (line.end || 0) - (line.time || 0);
    if (!text || span <= 0.05) return [];
    const cap = Math.min(span, text.length * 0.5 + 2);
    const singSpan = cap * 0.9;

    const units = [];
    let buffer = "";
    const flushBuffer = () => {
      if (buffer) {
        units.push({ text: buffer, weight: 1 + 0.15 * buffer.length });
        buffer = "";
      }
    };
    for (const ch of text) {
      if (/[\p{P}\p{S}\s]/u.test(ch)) {
        flushBuffer();
        units.push({ text: ch, weight: 0 });
      } else if (/[\u3000-\u9fff\uf900-\ufaff\u3040-\u30ff\uac00-\ud7af]/.test(ch)) {
        flushBuffer();
        units.push({ text: ch, weight: 1 });
      } else {
        buffer += ch;
      }
    }
    flushBuffer();

    const total = units.reduce((sum, unit) => sum + unit.weight, 0);
    if (total <= 0) return [];
    let cursor = line.time || 0;
    for (const unit of units) {
      const dur = (unit.weight / total) * singSpan;
      unit.start = cursor;
      unit.end = unit.weight > 0 ? cursor + dur : cursor;
      if (unit.weight > 0) cursor += dur;
    }
    return units.map((unit) => ({ text: unit.text, start: unit.start, end: unit.end }));
  }

  // 渲染层只认逐字路径：没有真实 words 的行（普通 LRC）补伪 words
  function fillEstimatedWords(lines) {
    for (const line of lines) {
      // 署名行不参与演唱，不需要逐字时间轴
      if (line.credit) continue;
      if (!line.words.length) {
        const words = estimateWords(line);
        if (words.length) line.words = words;
      }
    }
  }

  /* ---------------- 当前句定位 ----------------
     署名行是「一行一条、每条隔 1 秒」排在开头的，后面往往跟着十几秒前奏。
     照常规取「最后一个已开始的行」会让「录音助理」一直亮到第一句真正开口，
     所以给每条署名最多 CREDIT_DWELL 秒，走完就把当前句让给下一句。 */
  const CREDIT_DWELL = 1.6;

  function activeLineIndex(lines, position, tolerance = 0.02) {
    if (!lines || !lines.length) return -1;
    for (let index = lines.length - 1; index >= 0; index -= 1) {
      if (lines[index].time <= position + tolerance) {
        /* 署名行的 end 是下一条署名的时间（源数据每条只隔 1 秒），
           照 end 走会一秒一闪太赶；按固定停留时间走，滚动节奏才顺 */
        let next = index;
        while (next + 1 < lines.length && lines[next].credit) {
          if (position < lines[next].time + CREDIT_DWELL) break;
          next += 1;
        }
        return next;
      }
    }
    return -1;
  }

  /* ---------------- 统一入口 ----------------
     输入：{ lyric, tlyric, yrc, ytlrc, title, translationEnabled }
     输出：{ lines, fallback, format } —— lines 已按时间排序、译文已合并。 */
  function parse(options) {
    const {
      lyric = "",
      tlyric = "",
      yrc = "",
      ytlrc = "",
      title = "",
      translationEnabled = true,
    } = options || {};

    // 1. 网易逐字轨：精度最高，行 end 和字 end 都是源数据自带
    if (yrc && yrc.includes("(")) {
      const parsed = parseYrc(yrc, title);
      if (parsed.lines.length) {
        /* yrc 轨只有歌词本体，「作词/作曲/编曲…」这些署名只在行级轨里。
           不补回来的话，逐字歌词一上，这些信息就像被藏起来了 —— 补到最前面一起滚。 */
        const credits = lyric
          ? parseLrc(lyric, title).lines.filter((line) => line.credit)
          : [];
        if (credits.length) {
          // 文本去掉空白再比：yrc 里可能写成「作词 : 甲」，行级是「作词: 甲」
          const norm = (text) => String(text || "").replace(/\s+/g, "");
          const seen = new Set(parsed.lines.map((line) => norm(line.text)));
          const extra = credits.filter((line) => !seen.has(norm(line.text)));
          if (extra.length) parsed.lines = [...extra, ...parsed.lines].sort((a, b) => a.time - b.time);
        }
        if (translationEnabled) {
          if (ytlrc) mergeTranslation(parsed.lines, ytlrc);
          // ytlrc 缺席时退而求其次贴行级译文轨：先让行级轨（时间轴和译文轨天生对齐）
          // 自己配一次，再按原文文本映射到逐字行——直接拿逐字行对时间会漏掉一大片。
          if (tlyric) {
            const rowLines = lyric ? parseLrc(lyric, title).lines : [];
            if (rowLines.length) {
              mergeTranslation(rowLines, tlyric);
              mapTranslationByText(parsed.lines, rowLines);
              mapTranslationBySpan(parsed.lines, rowLines);
            }
            // 分句方式不同的地方（行级轨一整句、逐字轨拆成两句）文本对不上，
            // 再按时间就近兜底一轮——已有译文的行会自动跳过，只补还空着的。
            mergeTranslation(parsed.lines, tlyric);
          }
        }
        // yrc 里也可能混有纯行级行（纯音乐标记、间奏提示），一并兜底
        fillEstimatedWords(parsed.lines);
        return { lines: parsed.lines, fallback: [], format: "yrc" };
      }
    }

    // 2. LRC（含行内逐字标签的混排）：哪行带 <mm:ss.xx> 哪行就是逐字行
    const parsed = parseLrc(lyric, title);
    if (translationEnabled && tlyric) mergeTranslation(parsed.lines, tlyric);
    const hasWords = parsed.lines.some((line) => line.words.length);
    if (parsed.lines.length) fillEstimatedWords(parsed.lines);
    return {
      lines: parsed.lines,
      fallback: parsed.fallback,
      format: hasWords ? "enhanced-lrc" : parsed.lines.length ? "lrc" : "none",
    };
  }

  const api = { parse, parseLrc, parseYrc, parseEnhancedLrc, mergeTranslation, parseTransLines, estimateWords, lyricTimeFromStamp, activeLineIndex };

  // 浏览器：tv.js / app.js 都是经典脚本，挂全局；Node 单测走 module.exports
  if (typeof globalThis !== "undefined") globalThis.YiqiLyrics = api;
  if (typeof module === "object" && module.exports) module.exports = api;
})();
