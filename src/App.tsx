import {
  useEffect,
  useMemo,
  useRef,
  useState,
  type ChangeEvent,
  type DragEvent,
} from "react";
import {
  IconAlert,
  IconArrowLeft,
  IconArrowRight,
  IconCheck,
  IconDoc,
  IconDownload,
  IconBilibili,
  IconGitHub,
  IconMinus,
  IconPlus,
  IconRefresh,
  IconShield,
  IconUpload,
  IconX,
} from "./components/Icons";
import { processImageFile } from "./lib/browser-process";
import { readBlobPrefix } from "./lib/blob-bytes";
import type { CropBox } from "./lib/detect";
import { generateDocx } from "./lib/export-docx";
import { generatePdf } from "./lib/export-pdf";
import {
  CARD_SIZE_PRESETS,
  COPIES,
  DEFAULT_LAYOUT_SETTINGS,
  FORMAT_LABEL,
  LAYOUT_LIMITS,
  LIMITS,
  PAGE,
  clampCopies,
  buildGrid,
  buildLayout,
  formatBytes,
  formatMillimetres,
  makeOutputBaseName,
  type CardSizeOption,
  type InputFormat,
  type LayoutSettings,
  type SourceImage,
} from "./lib/spec";
import { screenCandidates, type CandidateFile, type RejectedCandidate } from "./lib/validation";
import {
  cardsForImport,
  deckCounts,
  parseLocalDeck,
  remoteDeckUrl,
  type ImportCard,
  type ParsedDeck,
} from "./lib/deck-import";
import { DeckRequestError, fetchDeckCardImage, fetchRemoteDeck } from "./lib/deck-service";
import "./styles.css";

const VIDEO_URL = "https://www.bilibili.com/video/BV1AeSEziE6E?vd_source=c8d718442e2dd0729075ec83c07e3a06";
const BILIBILI_ACCOUNT_URL = "https://space.bilibili.com/344247501";
const GITHUB_ACCOUNT_URL = "https://github.com/1727538613";

type RowStatus = "pending" | "processing" | "ready" | "cropped" | "failed";

interface RowResult {
  kind: "ready" | "cropped";
  card: SourceImage;
  previewUrl: string;
  sourceWidth: number;
  sourceHeight: number;
  box?: CropBox;
}

interface PrintRow {
  id: string;
  file: File;
  name: string;
  size: number;
  format: InputFormat;
  /** How many times this card is placed in the print run (1–9). */
  copies: number;
  previewUrl: string;
  status: RowStatus;
  error?: string;
  result?: RowResult;
}

interface BrowserCandidate extends CandidateFile {
  file: File;
}

interface DownloadFile {
  url: string;
  name: string;
  size: number;
}

interface Outputs {
  docx: DownloadFile;
  pdf: DownloadFile;
  validCount: number;
  placements: number;
  pages: number;
}

type DeckCardState = "loading" | "ready" | "missing";
interface DeckPreviewCard extends ImportCard {
  status: DeckCardState;
  previewUrl?: string;
  bytes?: Uint8Array<ArrayBuffer>;
  width?: number;
  height?: number;
  error?: string;
}
interface DeckPreview {
  deck: ParsedDeck;
  origin: string;
  cards: DeckPreviewCard[];
  loaded: number;
}

const SAMPLE_DECK = "#main\n89631139\n89631139\n89631139\n97268402\n97268402\n#extra\n11443677\n!side";

type Progress =
  | { phase: "images"; current: number; total: number }
  | { phase: "docx" }
  | { phase: "pdf" };

let fallbackId = 0;
function newId(): string {
  if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") return crypto.randomUUID();
  fallbackId += 1;
  return `input-${Date.now()}-${fallbackId}`;
}

function nextFrame(): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, 0));
}

function parseMillimetres(raw: string, minimum: number, maximum: number): number | null {
  const text = raw.trim();
  if (text === "") return null;
  const value = Number(text);
  if (!Number.isFinite(value) || value < minimum || value > maximum) return null;
  return Math.round(value * 100) / 100;
}

const STATUS_LABEL: Record<RowStatus, string> = {
  pending: "待生成",
  processing: "正在识别",
  ready: "整卡可用",
  cropped: "已裁出卡面",
  failed: "未采用",
};

function TermsDialog({ open, onClose }: { open: boolean; onClose: () => void }) {
  useEffect(() => {
    if (!open) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [open, onClose]);

  if (!open) return null;
  return (
    <div
      className="modal-backdrop"
      role="presentation"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) onClose();
      }}
    >
      <section className="terms-dialog" role="dialog" aria-modal="true" aria-labelledby="terms-title">
        <div className="terms-top">
          <div className="terms-icon"><IconShield size={22} /></div>
          <h2 id="terms-title">使用提示</h2>
          <button type="button" className="icon-button modal-close" onClick={onClose} aria-label="关闭使用提示">
            <IconX size={20} />
          </button>
        </div>
        <div className="terms-copy">
          <p><strong>手动图片只在本机处理。</strong>你手动选择或拖入的图片、裁出的卡图、生成的 Word 和 PDF 都在浏览器内完成，不上传到服务器，也不存入账号或图库。只有主动使用“从游戏王卡组导入”时，卡组链接或卡号会经本站的 Netlify Function 联网读取卡表并从简中卡图 CDN 取图，不经过公共代理，也不上传你手动添加的图片。刷新、关闭或清空后，本次内容不再保留，请及时保存下载的文件。</p>
          <p><strong>仅用于合法用途。</strong>请只使用你本人有权使用的素材，仅用于个人合法打印；不要上传违法、侵权或涉及他人隐私的内容。</p>
          <p><strong>先看结果，再打印。</strong>标红的图片不会被采用，可能不会进入最终文件。自动裁剪支持完整、大致正放的官方宣传图，以及竖版或横版截图里一张完整、正放、与背景有明显区分的卡片。多张完整卡竞争、相邻残卡、遮挡、倾斜或太糊时会拒绝；拿不准请先在外面裁好，再用“已经裁好的卡图”上传。</p>
          <p><strong>成品由你保管。</strong>本工具不提供卡图库，不公开展示或分享素材。下载后的文件请勿用于侵权传播。</p>
        </div>
        <button type="button" className="terms-confirm" onClick={onClose} autoFocus>我知道了</button>
      </section>
    </div>
  );
}

/** Layout changes at the same 980px breakpoint as `.studio` in styles.css. */
function useCompactLayout(): boolean {
  const [compact, setCompact] = useState(() => window.matchMedia("(max-width: 980px)").matches);
  useEffect(() => {
    const media = window.matchMedia("(max-width: 980px)");
    const update = () => setCompact(media.matches);
    media.addEventListener("change", update);
    return () => media.removeEventListener("change", update);
  }, []);
  return compact;
}

function OutputPanel({
  outputs,
  failedCount,
  onDownload,
}: {
  outputs: Outputs;
  failedCount: number;
  onDownload: (file: DownloadFile) => void;
}) {
  return (
    <div className="outputs" aria-live="polite">
      <div className="success-line">
        <span className="success-mark"><IconCheck size={17} /></span>
        <div>
          <strong>打印稿已准备好</strong>
          <p>{outputs.validCount} 款 · 共 {outputs.placements} 张 · {outputs.pages} 页</p>
        </div>
      </div>
      {failedCount > 0 && (
        <p className="skipped-note"><IconAlert size={15} /> 有 {failedCount} 张未采用，没有进入成品。</p>
      )}
      <div className="download-grid">
        <button type="button" className="download-button primary-download" onClick={() => onDownload(outputs.docx)}>
          <span className="download-icon"><IconDoc size={24} /></span>
          <span className="download-copy"><strong>下载 Word</strong><small>.docx · {formatBytes(outputs.docx.size)}</small></span>
          <IconDownload size={20} />
        </button>
        <button type="button" className="download-button outline-download" onClick={() => onDownload(outputs.pdf)}>
          <span className="download-icon"><IconDoc size={24} /></span>
          <span className="download-copy"><strong>下载 PDF</strong><small>.pdf · {formatBytes(outputs.pdf.size)}</small></span>
          <IconDownload size={20} />
        </button>
      </div>
      <p className="save-hint">离开前记得保存下载文件，刷新后不会保留。</p>
    </div>
  );
}

function App() {
  const [rows, setRows] = useState<PrintRow[]>([]);
  const [bulkCopies, setBulkCopies] = useState<number>(COPIES.defaultValue);
  const [sizeOption, setSizeOption] = useState<CardSizeOption>("standard");
  const [layoutSettings, setLayoutSettings] = useState<LayoutSettings>({ ...DEFAULT_LAYOUT_SETTINGS });
  const [customWidthInput, setCustomWidthInput] = useState(formatMillimetres(DEFAULT_LAYOUT_SETTINGS.cardWidthMm));
  const [customHeightInput, setCustomHeightInput] = useState(formatMillimetres(DEFAULT_LAYOUT_SETTINGS.cardHeightMm));
  const [gapInput, setGapInput] = useState(formatMillimetres(DEFAULT_LAYOUT_SETTINGS.gapMm));
  const [agreed, setAgreed] = useState(false);
  const [showTerms, setShowTerms] = useState(false);
  const [outputs, setOutputs] = useState<Outputs | null>(null);
  const [isProcessing, setIsProcessing] = useState(false);
  const [isReadingFiles, setIsReadingFiles] = useState(false);
  const [progress, setProgress] = useState<Progress | null>(null);
  const [runComplete, setRunComplete] = useState(false);
  const [operationError, setOperationError] = useState<string | null>(null);
  const [rejected, setRejected] = useState<RejectedCandidate[]>([]);
  const [dragActive, setDragActive] = useState(false);
  const [previewPage, setPreviewPage] = useState(0);
  const [deckInput, setDeckInput] = useState("");
  const [deckPreview, setDeckPreview] = useState<DeckPreview | null>(null);
  const [deckBusy, setDeckBusy] = useState(false);
  const [deckError, setDeckError] = useState<string | null>(null);
  const [deckNotice, setDeckNotice] = useState<string | null>(null);
  const compactLayout = useCompactLayout();

  const inputRef = useRef<HTMLInputElement>(null);
  const deckFileRef = useRef<HTMLInputElement>(null);
  const mobileOutputRef = useRef<HTMLElement>(null);
  const inspectorRef = useRef<HTMLElement>(null);
  const trackedUrls = useRef(new Set<string>());
  const deckPreviewUrls = useRef(new Set<string>());
  const deckRun = useRef(0);
  const operationId = useRef(0);

  const trackUrl = (url: string) => {
    trackedUrls.current.add(url);
    return url;
  };
  const releaseUrl = (url: string) => {
    if (trackedUrls.current.delete(url)) URL.revokeObjectURL(url);
  };
  const releaseOutputUrls = (value: Outputs) => {
    releaseUrl(value.docx.url);
    releaseUrl(value.pdf.url);
  };

  useEffect(() => {
    const urls = trackedUrls.current;
    const previews = deckPreviewUrls.current;
    return () => {
      for (const url of urls) URL.revokeObjectURL(url);
      urls.clear();
      for (const url of previews) URL.revokeObjectURL(url);
      previews.clear();
    };
  }, []);

  // On phones the generated download panel is placed near the upload area
  // (instead of after the whole input tray). Bring it into view on completion
  // so the next action is visible without hunting down a long page.
  useEffect(() => {
    if (!compactLayout) return;
    if (outputs) {
      mobileOutputRef.current?.scrollIntoView({ behavior: "smooth", block: "start" });
    } else if (runComplete && !progress) {
      inspectorRef.current?.scrollIntoView({ behavior: "smooth", block: "start" });
    }
  }, [compactLayout, outputs, runComplete, progress]);

  function invalidateOutputs() {
    if (outputs) {
      releaseOutputUrls(outputs);
      setOutputs(null);
    }
    setRunComplete(false);
    setOperationError(null);
  }

  function openPicker() {
    if (isProcessing || isReadingFiles || deckBusy) return;
    inputRef.current?.click();
  }

  async function addFiles(fileList: File[]) {
    if (fileList.length === 0 || isProcessing || isReadingFiles) return;
    setIsReadingFiles(true);
    try {
      const candidates: BrowserCandidate[] = [];
      const unreadable: RejectedCandidate[] = [];
      // Keep one unreadable picker file from rejecting every other image in
      // the same selection. This matters on phone galleries where one cloud
      // item can lose its temporary content-URI permission.
      for (const file of fileList) {
        try {
          candidates.push({
            file,
            name: file.name,
            size: file.size,
            prefix: await readBlobPrefix(file, 12),
          });
        } catch {
          unreadable.push({
            name: file.name || "所选的图片",
            message: "读取文件时出了点问题，请重新选择一次。",
          });
        }
      }
      const screened = screenCandidates(rows.map((row) => row.size), candidates);
      const previewFailures: RejectedCandidate[] = [];
      if (screened.accepted.length > 0) {
        const additions: PrintRow[] = [];
        for (const { candidate, format } of screened.accepted) {
          try {
            additions.push({
              id: newId(),
              file: candidate.file,
              name: candidate.name,
              size: candidate.size,
              format,
              copies: bulkCopies,
              previewUrl: trackUrl(URL.createObjectURL(candidate.file)),
              status: "pending",
            });
          } catch {
            previewFailures.push({
              name: candidate.name || "所选的图片",
              message: "读取文件时出了点问题，请重新选择一次。",
            });
          }
        }
        if (additions.length > 0) {
          invalidateOutputs();
          setRows((previous) => [...previous, ...additions]);
          setPreviewPage(0);
        }
      }
      setRejected([...screened.rejected, ...unreadable, ...previewFailures]);
    } catch {
      setRejected([{ name: "所选的图片", message: "读取文件时出了点问题，请重新选择一次。" }]);
    } finally {
      setIsReadingFiles(false);
    }
  }

  function handleInputChange(event: ChangeEvent<HTMLInputElement>) {
    const selected = Array.from(event.target.files ?? []);
    event.target.value = "";
    void addFiles(selected);
  }

  function handleDrop(event: DragEvent<HTMLDivElement>) {
    event.preventDefault();
    setDragActive(false);
    if (isProcessing || isReadingFiles || deckBusy) return;
    void addFiles(Array.from(event.dataTransfer.files));
  }

  function removeRow(id: string) {
    if (isProcessing) return;
    const row = rows.find((item) => item.id === id);
    if (!row) return;
    releaseUrl(row.previewUrl);
    if (row.result && row.result.previewUrl !== row.previewUrl) releaseUrl(row.result.previewUrl);
    invalidateOutputs();
    setRows((previous) => previous.filter((item) => item.id !== id));
  }

  function releaseDeckPreviews() {
    for (const url of deckPreviewUrls.current) URL.revokeObjectURL(url);
    deckPreviewUrls.current.clear();
  }

  function discardDeckPreview() {
    deckRun.current += 1;
    releaseDeckPreviews();
    setDeckPreview(null);
    setDeckBusy(false);
    setDeckError(null);
  }

  function deckOriginLabel(deck: ParsedDeck): string {
    if (deck.source === "url") return `YGOPRODeck${deck.title ? ` · ${deck.title}` : ""}`;
    if (deck.source === "ygo-da") return `YGO-DA 卡组链接${deck.title ? ` · ${deck.title}` : ""}`;
    if (deck.source === "ydke") return "ydke:// 卡组码";
    return "YDK 文件或文本";
  }

  async function loadDeck(sourceText = deckInput) {
    if (isProcessing || deckBusy) return;
    const text = sourceText.trim();
    if (!text) {
      setDeckError("请先粘贴卡图卡组链接、ydke 卡组码，或 YDK 文本。");
      return;
    }
    const run = ++deckRun.current;
    releaseDeckPreviews();
    setDeckPreview(null);
    setDeckError(null);
    setDeckNotice(null);
    setDeckBusy(true);
    try {
      const remote = remoteDeckUrl(text);
      const deck = remote ? await fetchRemoteDeck(remote) : parseLocalDeck(text);
      if (run !== deckRun.current) return;
      const rows = cardsForImport(deck);
      const cards: DeckPreviewCard[] = rows.map((row) => ({ ...row, status: "loading" as const }));
      setDeckPreview({ deck, origin: deckOriginLabel(deck), cards, loaded: 0 });
      let cursor = 0;
      let completed = 0;
      const worker = async () => {
        while (true) {
          const index = cursor;
          cursor += 1;
          if (index >= cards.length) return;
          const card = cards[index];
          let next: DeckPreviewCard;
          try {
            const image = await fetchDeckCardImage(card.code);
            if (run !== deckRun.current) return;
            const previewUrl = trackUrl(URL.createObjectURL(new Blob([image.bytes], { type: "image/jpeg" })));
            trackedUrls.current.delete(previewUrl);
            deckPreviewUrls.current.add(previewUrl);
            next = { ...card, status: "ready", previewUrl, bytes: image.bytes, width: image.width, height: image.height };
          } catch (error) {
            next = { ...card, status: "missing", error: error instanceof Error ? error.message : "卡图读取失败" };
          }
          if (run !== deckRun.current) {
            if (next.previewUrl) {
              deckPreviewUrls.current.delete(next.previewUrl);
              URL.revokeObjectURL(next.previewUrl);
            }
            return;
          }
          completed += 1;
          setDeckPreview((previous) => previous ? {
            ...previous,
            loaded: completed,
            cards: previous.cards.map((item) => item.key === card.key ? next : item),
          } : previous);
        }
      };
      await Promise.all([0, 1, 2].map(worker));
    } catch (error) {
      if (run === deckRun.current) {
        const message = error instanceof DeckRequestError || error instanceof Error ? error.message : "解析卡组时出了点问题。";
        setDeckError(message);
        setDeckPreview(null);
      }
    } finally {
      if (run === deckRun.current) setDeckBusy(false);
    }
  }

  async function handleDeckFile(event: ChangeEvent<HTMLInputElement>) {
    const file = event.target.files?.[0];
    event.target.value = "";
    if (!file) return;
    if (file.size > 512_000) {
      setDeckError("这个 YDK 文件超过 500 KB，不像是普通卡组文件，请检查后重试。");
      return;
    }
    try {
      const text = await file.text();
      setDeckInput(text);
      await loadDeck(text);
    } catch {
      setDeckError("读取 YDK 文件时出了点问题，请重新选择文件。");
    }
  }

  function addDeckToRows() {
    if (!deckPreview || deckBusy || isProcessing) return;
    const ready = deckPreview.cards.filter((card) => card.status === "ready" && card.previewUrl && card.bytes);
    if (ready.length === 0) return;
    const additions: PrintRow[] = ready.map((card) => {
      const previewUrl = card.previewUrl!;
      if (deckPreviewUrls.current.delete(previewUrl)) trackedUrls.current.add(previewUrl);
      const base = card.name ? `${card.name} · ${card.code}` : `卡号 ${card.code}`;
      const name = `${base}.jpg`;
      const id = newId();
      return {
        id,
        file: new File([card.bytes!], name, { type: "image/jpeg" }),
        name,
        size: card.bytes!.byteLength,
        format: "jpg",
        copies: card.count,
        previewUrl,
        status: "ready",
        result: {
          kind: "ready",
          card: {
            id, name, width: card.width!, height: card.height!, type: "jpg",
            data: card.bytes!, sourceFormat: "jpg", wasCropped: false,
          },
          previewUrl,
          sourceWidth: card.width!,
          sourceHeight: card.height!,
        },
      };
    });
    invalidateOutputs();
    setRows((previous) => [...previous, ...additions]);
    setPreviewPage(0);
    setDeckNotice(`已从「${deckPreview.origin}」加入 ${additions.length} 款卡图，份数沿用卡组数量。`);
    setDeckPreview(null);
    setDeckInput("");
    setDeckError(null);
  }

  function resetAll() {
    if (isProcessing) return;
    operationId.current += 1;
    discardDeckPreview();
    setDeckInput("");
    setDeckNotice(null);
    invalidateOutputs();
    for (const row of rows) {
      releaseUrl(row.previewUrl);
      if (row.result && row.result.previewUrl !== row.previewUrl) releaseUrl(row.result.previewUrl);
    }
    setRows([]);
    setRejected([]);
    setAgreed(false);
    setProgress(null);
    setRunComplete(false);
    setOperationError(null);
    setPreviewPage(0);
    setBulkCopies(COPIES.defaultValue);
    setSizeOption("standard");
    setLayoutSettings({ ...DEFAULT_LAYOUT_SETTINGS });
    setCustomWidthInput(formatMillimetres(DEFAULT_LAYOUT_SETTINGS.cardWidthMm));
    setCustomHeightInput(formatMillimetres(DEFAULT_LAYOUT_SETTINGS.cardHeightMm));
    setGapInput(formatMillimetres(DEFAULT_LAYOUT_SETTINGS.gapMm));
  }

  function setEveryRowCopies(value: number) {
    if (rows.length === 0 || rows.every((row) => row.copies === value)) return;
    setRows(rows.map((row) => ({ ...row, copies: value })));
    invalidateOutputs();
    setPreviewPage(0);
  }

  function changeBulkCopies(next: number) {
    if (isProcessing) return;
    const value = clampCopies(next);
    if (value === bulkCopies) return;
    setBulkCopies(value);
    // This is the quick "set all" action. Individual rows remain adjustable
    // afterwards, and the explicit apply button can re-apply this same value.
    setEveryRowCopies(value);
  }

  function applyBulkCopies() {
    if (isProcessing) return;
    setEveryRowCopies(bulkCopies);
  }

  function changeRowCopies(id: string, next: number) {
    if (isProcessing) return;
    const row = rows.find((item) => item.id === id);
    if (!row) return;
    const value = clampCopies(next);
    if (row.copies === value) return;
    setRows(rows.map((item) => (item.id === id ? { ...item, copies: value } : item)));
    invalidateOutputs();
    setPreviewPage(0);
  }

  function changeLayoutSettings(next: LayoutSettings) {
    if (isProcessing) return;
    if (
      next.cardWidthMm === layoutSettings.cardWidthMm
      && next.cardHeightMm === layoutSettings.cardHeightMm
      && next.gapMm === layoutSettings.gapMm
    ) return;
    setLayoutSettings(next);
    invalidateOutputs();
    setPreviewPage(0);
  }

  function changeSizeOption(next: CardSizeOption) {
    if (isProcessing || next === sizeOption) return;
    setSizeOption(next);
    if (next === "custom") {
      setCustomWidthInput(formatMillimetres(layoutSettings.cardWidthMm));
      setCustomHeightInput(formatMillimetres(layoutSettings.cardHeightMm));
      return;
    }
    const preset = CARD_SIZE_PRESETS.find((option) => option.id === next);
    if (!preset) return;
    setCustomWidthInput(formatMillimetres(preset.widthMm));
    setCustomHeightInput(formatMillimetres(preset.heightMm));
    changeLayoutSettings({ ...layoutSettings, cardWidthMm: preset.widthMm, cardHeightMm: preset.heightMm });
  }

  function changeCustomWidth(raw: string) {
    setCustomWidthInput(raw);
    const value = parseMillimetres(raw, LAYOUT_LIMITS.minCardWidthMm, LAYOUT_LIMITS.maxCardWidthMm);
    if (value !== null) changeLayoutSettings({ ...layoutSettings, cardWidthMm: value });
  }

  function changeCustomHeight(raw: string) {
    setCustomHeightInput(raw);
    const value = parseMillimetres(raw, LAYOUT_LIMITS.minCardHeightMm, LAYOUT_LIMITS.maxCardHeightMm);
    if (value !== null) changeLayoutSettings({ ...layoutSettings, cardHeightMm: value });
  }

  function changeGap(raw: string) {
    setGapInput(raw);
    const value = parseMillimetres(raw, LAYOUT_LIMITS.minGapMm, LAYOUT_LIMITS.maxGapMm);
    if (value !== null) changeLayoutSettings({ ...layoutSettings, gapMm: value });
  }

  async function handleGenerate() {
    if (isProcessing || deckBusy || rows.length === 0 || !agreed) return;
    const op = ++operationId.current;
    if (outputs) {
      releaseOutputUrls(outputs);
      setOutputs(null);
    }
    setOperationError(null);
    setRunComplete(false);
    setRejected([]);
    setIsProcessing(true);
    let working = rows.map((row) => ({ ...row }));
    try {
      const total = working.length;
      for (let index = 0; index < working.length; index += 1) {
        const row = working[index];
        if (row.status !== "pending") continue;
        working[index] = { ...row, status: "processing", error: undefined };
        setRows([...working]);
        setProgress({ phase: "images", current: index + 1, total });
        await nextFrame();
        let processed;
        try {
          processed = await processImageFile(row.file, row.format, row.id, row.previewUrl);
        } catch {
          processed = { ok: false as const, message: "这张图片处理失败，请换一张。其他图片不受影响。" };
        }
        if (op !== operationId.current) return;
        if (processed.ok) {
          trackUrl(processed.previewUrl);
          working[index] = {
            ...row,
            status: processed.kind,
            error: undefined,
            result: {
              kind: processed.kind,
              card: processed.card,
              previewUrl: processed.previewUrl,
              sourceWidth: processed.sourceWidth,
              sourceHeight: processed.sourceHeight,
              box: processed.box,
            },
          };
        } else {
          working[index] = { ...row, status: "failed", error: processed.message, result: undefined };
        }
        setRows([...working]);
        await nextFrame();
      }

      const successfulRows = working.filter((row) => row.result !== undefined);
      const successful = successfulRows.flatMap((row) => (row.result ? [row.result.card] : []));
      if (successful.length === 0) {
        setProgress(null);
        setRunComplete(true);
        return;
      }
      const copyCounts = successfulRows.map((row) => row.copies);

      setProgress({ phase: "docx" });
      await nextFrame();
      const docx = await generateDocx(successful, copyCounts, layoutSettings);
      if (op !== operationId.current) return;
      setProgress({ phase: "pdf" });
      await nextFrame();
      const pdf = await generatePdf(successful, copyCounts, layoutSettings);
      if (op !== operationId.current) return;
      if (docx.pageCount !== pdf.pageCount) throw new Error("exporter page count mismatch");

      const pages = docx.pageCount;
      const placements = copyCounts.reduce((sum, count) => sum + count, 0);
      const baseName = makeOutputBaseName(successful.length, placements, pages);
      const nextOutputs: Outputs = {
        docx: { url: trackUrl(URL.createObjectURL(docx.blob)), name: `${baseName}.docx`, size: docx.blob.size },
        pdf: { url: trackUrl(URL.createObjectURL(pdf.blob)), name: `${baseName}.pdf`, size: pdf.blob.size },
        validCount: successful.length,
        placements,
        pages,
      };
      setOutputs(nextOutputs);
      setRunComplete(true);
    } catch (error) {
      console.error("print export failed", error);
      setOperationError("生成打印稿时出了点问题。图片和设置都还在，请再生成一次；若仍然失败，可以先减少图片数量。");
      setRunComplete(true);
    } finally {
      if (op === operationId.current) {
        setProgress(null);
        setIsProcessing(false);
      }
    }
  }

  function downloadFile(file: DownloadFile) {
    const anchor = document.createElement("a");
    anchor.href = file.url;
    anchor.download = file.name;
    anchor.rel = "noopener";
    document.body.appendChild(anchor);
    anchor.click();
    anchor.remove();
  }

  const failedCount = rows.filter((row) => row.status === "failed").length;
  const validRows = useMemo(() => rows.filter((row) => row.status !== "failed"), [rows]);
  const previewGrid = useMemo(() => buildGrid(layoutSettings), [layoutSettings]);
  const previewLayout = useMemo(() => {
    const dimensions = validRows.map((row) =>
      row.result ? { width: row.result.card.width, height: row.result.card.height } : { width: 471, height: 656 },
    );
    return buildLayout(dimensions, validRows.map((row) => row.copies), layoutSettings);
  }, [validRows, layoutSettings]);
  const totalCopies = validRows.reduce((sum, row) => sum + row.copies, 0);
  const currentPreviewPage = Math.min(previewPage, Math.max(previewLayout.length - 1, 0));
  const previewPlacements = previewLayout[currentPreviewPage]?.placements ?? [];
  const placementBySlot = new Map(previewPlacements.map((placement) => [placement.slotIndex, placement]));
  const gapValue = parseMillimetres(gapInput, LAYOUT_LIMITS.minGapMm, LAYOUT_LIMITS.maxGapMm);
  const customWidthValue = parseMillimetres(
    customWidthInput,
    LAYOUT_LIMITS.minCardWidthMm,
    LAYOUT_LIMITS.maxCardWidthMm,
  );
  const customHeightValue = parseMillimetres(
    customHeightInput,
    LAYOUT_LIMITS.minCardHeightMm,
    LAYOUT_LIMITS.maxCardHeightMm,
  );
  const customWidthInvalid = sizeOption === "custom" && customWidthValue === null;
  const customHeightInvalid = sizeOption === "custom" && customHeightValue === null;
  const gapInvalid = gapValue === null;
  const layoutInputsValid = !customWidthInvalid && !customHeightInvalid && !gapInvalid;
  const progressPercent =
    progress?.phase === "images" ? Math.round((progress.current / progress.total) * 100) : 100;

  return (
    <div className="app">
      <header className="site-header">
        <a className="brand" href="./" aria-label="卡图打印助手首页">
          <span className="brand-mark">
            <img src="./brand/at-logo.jpg" alt="" width="36" height="36" draggable={false} />
          </span>
          <span className="brand-name">卡图打印助手</span>
          <span className="brand-maker">by at</span>
<span className="brand-version">A4 · 本地排版</span>
        </a>
        <button type="button" className="header-link" onClick={() => setShowTerms(true)}>
          <IconShield size={17} />
          使用提示
        </button>
      </header>

      <main>
        <section className="workbench-intro" aria-labelledby="page-title">
          <h1 id="page-title">卡图打印稿</h1>
          <p className="workbench-lead">整卡直接排版；官方宣传图或游戏截图自动找卡。</p>
        </section>

        <div className="studio">
          <section className="controls" aria-label="准备打印稿">
            <input
              ref={inputRef}
              id="card-files"
              className="visually-hidden"
              type="file"
              accept=".jpg,.jpeg,.jfif,.png,.webp,image/jpeg,image/png,image/webp"
              multiple
              onChange={handleInputChange}
              tabIndex={-1}
            />
            <div
              className={`dropzone ${dragActive ? "is-dragging" : ""} ${rows.length > 0 ? "is-compact" : ""}`}
              onDragEnter={(event) => {
                event.preventDefault();
                if (!isProcessing && !isReadingFiles) setDragActive(true);
              }}
              onDragOver={(event) => event.preventDefault()}
              onDragLeave={(event) => {
                if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setDragActive(false);
              }}
              onDrop={handleDrop}
            >
              <button
                type="button"
                className="dropzone-button"
                onClick={openPicker}
                disabled={isProcessing || isReadingFiles}
                aria-describedby="upload-rules"
              >
                <span className="upload-art" aria-hidden="true"><IconUpload size={24} /></span>
                <span className="upload-copy">
                  <strong>{isReadingFiles ? "正在查看图片…" : rows.length > 0 ? "继续添加图片" : "添加卡图"}</strong>
                  <span>{rows.length > 0 ? "可多选，也可以拖入图片" : "点击选择，或把图片拖到这里"}</span>
                </span>
                {rows.length === 0 && <span className="upload-cta">选择图片</span>}
              </button>
              <p id="upload-rules" className="upload-rules">
                <span>JPG · PNG · WebP</span>
                <span>最多 {LIMITS.maxFiles} 张</span>
                <span>单张 ≤ {formatBytes(LIMITS.maxFileBytes)}</span>
                <span>整批 ≤ {formatBytes(LIMITS.maxBatchBytes)}</span>
                <span>手动添加的图片只在本机处理</span>
              </p>
            </div>

            <section className="deck-import" aria-labelledby="deck-import-title">
              <div className="deck-import-head">
                <div>
                  <h2 id="deck-import-title">从游戏王卡组导入</h2>
                  <p>粘贴公开卡组链接、YDK 文本或 ydke 卡组码，自动查找简中卡图并加入排版。</p>
                </div>
                <span className="deck-network-chip">联网导入</span>
              </div>
              <textarea
                className="deck-input"
                aria-label="卡组链接或YDK内容"
                value={deckInput}
                onChange={(event) => { setDeckInput(event.target.value); setDeckError(null); setDeckNotice(null); }}
                placeholder="粘贴 YGOPRODeck 卡组链接、ydke:// 卡组码，或 #main … YDK 文本"
                rows={3}
                spellCheck={false}
                disabled={deckBusy || isProcessing}
              />
              <div className="deck-actions">
                <button
                  type="button"
                  className="deck-primary"
                  onClick={() => void loadDeck()}
                  disabled={deckBusy || isProcessing || deckInput.trim() === ""}
                >
                  {deckBusy && !deckPreview ? "正在读取卡组…" : "解析卡组"}
                </button>
                <button
                  type="button"
                  className="deck-secondary"
                  onClick={() => deckFileRef.current?.click()}
                  disabled={deckBusy || isProcessing}
                >
                  上传 .ydk
                </button>
                <button
                  type="button"
                  className="deck-secondary"
                  onClick={() => {
                    setDeckInput(SAMPLE_DECK);
                    setDeckError(null);
                    setDeckNotice(null);
                    void loadDeck(SAMPLE_DECK);
                  }}
                  disabled={deckBusy || isProcessing}
                >
                  示例卡组
                </button>
                <input
                  ref={deckFileRef}
                  type="file"
                  className="visually-hidden"
                  accept=".ydk,text/plain"
                  onChange={(event) => void handleDeckFile(event)}
                  aria-label="上传YDK文件"
                  tabIndex={-1}
                />
              </div>
              <p className="deck-privacy">联网导入只把卡组链接或卡号交给本站的 Netlify Function，再从简中卡图 CDN 取图；不经过公共代理，不上传手动添加的图片。</p>
              {deckError && (
                <div className="deck-message is-error" role="alert">
                  <IconAlert size={17} /><span>{deckError}</span>
                </div>
              )}
              {deckNotice && (
                <div className="deck-message is-success" role="status">
                  <IconCheck size={17} /><span>{deckNotice}</span>
                </div>
              )}
              {deckPreview && (() => {
                const counts = deckCounts(deckPreview.deck);
                const readyCount = deckPreview.cards.filter((card) => card.status === "ready").length;
                const missingCount = deckPreview.cards.filter((card) => card.status === "missing").length;
                return (
                  <div className="deck-preview" aria-label="卡组导入预览">
                    <div className="deck-preview-head">
                      <div>
                        <strong>已解析「{deckPreview.origin}」</strong>
                        <span>主卡组 {counts.main} 张 · 额外 {counts.extra} 张 · 副卡组 {counts.side} 张（默认不导入副卡组）</span>
                      </div>
                      <span className="deck-count-chip">主＋额外 {counts.distinct} 种</span>
                    </div>
                    {deckBusy && (
                      <p className="deck-progress" role="status">正在获取简中卡图 {deckPreview.loaded} / {deckPreview.cards.length}…</p>
                    )}
                    <ul className="deck-card-list" aria-label="待导入卡片">
                      {deckPreview.cards.map((card) => (
                        <li key={card.key} className={`deck-card-item is-${card.status}`}>
                          <div className="deck-card-thumb">
                            {card.status === "ready" && card.previewUrl
                              ? <img src={card.previewUrl} alt="" draggable={false} />
                              : <span aria-hidden="true">{card.status === "loading" ? "…" : "?"}</span>}
                          </div>
                          <div className="deck-card-copy">
                            <strong title={card.name || card.code}>{card.name || `卡号 ${card.code}`}</strong>
                            <span>{card.code} · {card.section === "main" ? "主卡组" : "额外卡组"} · {card.count} 份</span>
                            <small>
                              {card.status === "loading" && "正在取简中卡图…"}
                              {card.status === "ready" && "简中卡图已就绪"}
                              {card.status === "missing" && (card.error || "简中卡图暂未找到")}
                            </small>
                          </div>
                        </li>
                      ))}
                    </ul>
                    {missingCount > 0 && !deckBusy && (
                      <p className="deck-missing-note">有 {missingCount} 款没有取得简中卡图，加入时会自动跳过；其余 {readyCount} 款仍可导入。</p>
                    )}
                    <div className="deck-preview-actions">
                      <button
                        type="button"
                        className="deck-primary"
                        onClick={addDeckToRows}
                        disabled={deckBusy || isProcessing || readyCount === 0}
                      >
                        {deckBusy ? "正在取图…" : `加入可用的 ${readyCount} 款`}
                      </button>
                      <button
                        type="button"
                        className="deck-cancel"
                        onClick={discardDeckPreview}
                      >
                        取消导入
                      </button>
                    </div>
                  </div>
                );
              })()}
            </section>

            {rejected.length > 0 && (
              <div className="notice notice-warning" role="alert">
                <div className="notice-icon"><IconAlert size={20} /></div>
                <div className="notice-body">
                  <strong>{rejected.length} 个文件没有加入本次排版</strong>
                  <ul>
                    {rejected.slice(0, 4).map((item, index) => (
                      <li key={`${item.name}-${index}`}><span>{item.name}</span>{item.message}</li>
                    ))}
                  </ul>
                  {rejected.length > 4 && <span>另有 {rejected.length - 4} 条提示未展开。</span>}
                </div>
                <button type="button" className="icon-button notice-close" onClick={() => setRejected([])} aria-label="关闭文件提示">
                  <IconX size={17} />
                </button>
              </div>
            )}

            {compactLayout && outputs && (
              <section className="mobile-outputs" ref={mobileOutputRef} aria-label="已生成的打印稿">
                <OutputPanel outputs={outputs} failedCount={failedCount} onDownload={downloadFile} />
              </section>
            )}

            {rows.length > 0 && (
              <section className="tray" aria-labelledby="tray-title">
                <div className="tray-head">
                  <div>
                    <h2 id="tray-title">已选卡图 <span className="count-badge">{rows.length}</span></h2>
                    <p>按此顺序排版，每款连续重复。</p>
                  </div>
                  <button type="button" className="text-button" onClick={resetAll} disabled={isProcessing}>
                    <IconRefresh size={15} /> 全部清空
                  </button>
                </div>
                <ul className="file-list" aria-label="已选图片与识别结果">
                  {rows.map((row, index) => (
                    <li key={row.id} className={`file-row status-${row.status}`}>
                      <span className="file-index" aria-hidden="true">{String(index + 1).padStart(2, "0")}</span>
                      <div className="file-thumb">
                        <img src={row.result?.previewUrl ?? row.previewUrl} alt="" draggable={false} />
                        {row.status === "failed" && <span className="thumb-failed">×</span>}
                      </div>
                      <div className="file-main">
                        <div className="file-title-line">
                          <span className="file-name" title={row.name}>{row.name}</span>
                          <button
                            type="button"
                            className="icon-button remove-button"
                            onClick={() => removeRow(row.id)}
                            disabled={isProcessing}
                            aria-label={`移除 ${row.name}`}
                          >
                            <IconX size={16} />
                          </button>
                        </div>
                        <div className="file-subline">
                          <span className={`status-pill pill-${row.status}`}>
                            {row.status === "processing" && <span className="spinner tiny-spinner" aria-hidden="true" />}
                            {(row.status === "ready" || row.status === "cropped") && <IconCheck size={13} />}
                            {row.status === "failed" && <IconAlert size={13} />}
                            {STATUS_LABEL[row.status]}
                          </span>
                          <span className="file-meta">
                            {FORMAT_LABEL[row.format]} · {formatBytes(row.size)}
                            {row.result && ` · ${row.result.card.width}×${row.result.card.height} px`}
                          </span>
                        </div>
                        {row.status !== "failed" && (
                          <div className="row-copies">
                            <span className="row-copies-label">打印份数</span>
                            <div className="mini-stepper" role="group" aria-label={`${row.name} 打印份数`}>
                              <button
                                type="button"
                                onClick={() => changeRowCopies(row.id, row.copies - 1)}
                                disabled={isProcessing || row.copies <= COPIES.min}
                                aria-label={`减少 ${row.name} 的份数`}
                              >
                                <IconMinus size={15} />
                              </button>
                              <output className="mini-stepper-value" aria-live="polite" aria-label={`${row.name} 打印 ${row.copies} 份`}>
                                <strong>{row.copies}</strong><span>份</span>
                              </output>
                              <button
                                type="button"
                                onClick={() => changeRowCopies(row.id, row.copies + 1)}
                                disabled={isProcessing || row.copies >= COPIES.max}
                                aria-label={`增加 ${row.name} 的份数`}
                              >
                                <IconPlus size={15} />
                              </button>
                            </div>
                          </div>
                        )}
                        {row.status === "failed" && row.error && <p className="row-error">{row.error}</p>}
                      </div>
                    </li>
                  ))}
                </ul>
              </section>
            )}

            <section className="settings" aria-labelledby="copies-title">
              <div className="settings-copy">
                <h2 id="copies-title">统一设置份数</h2>
                <p>先把全部卡设为同一份数，再按需单独改。</p>
              </div>
              <div className="bulk-controls">
                <div className="stepper" role="group" aria-label="统一设置的份数">
                  <button
                    type="button"
                    onClick={() => changeBulkCopies(bulkCopies - 1)}
                    disabled={isProcessing || bulkCopies <= COPIES.min}
                    aria-label="减少统一份数"
                  >
                    <IconMinus size={22} />
                  </button>
                  <output className="stepper-value" aria-live="polite" aria-label={`统一设为 ${bulkCopies} 份`}>
                    <strong>{bulkCopies}</strong><span>份</span>
                  </output>
                  <button
                    type="button"
                    onClick={() => changeBulkCopies(bulkCopies + 1)}
                    disabled={isProcessing || bulkCopies >= COPIES.max}
                    aria-label="增加统一份数"
                  >
                    <IconPlus size={22} />
                  </button>
                </div>
                <button
                  type="button"
                  className="bulk-apply"
                  onClick={applyBulkCopies}
                  disabled={isProcessing || rows.length === 0}
                >
                  应用到全部
                </button>
              </div>
            </section>

            <section className="layout-settings" aria-labelledby="layout-title">
              <div className="layout-head">
                <div>
                  <h2 id="layout-title">卡牌尺寸与间距</h2>
                  <p>保持卡图比例，修改后自动重新分页。</p>
                </div>
                <span className="layout-summary">每页最多 {previewGrid.columns} × {previewGrid.rows} 张</span>
              </div>
              <div className="layout-fields">
                <div className="layout-field">
                  <label className="field-label" htmlFor="card-size-preset">卡牌尺寸</label>
                  <select
                    id="card-size-preset"
                    className="size-select"
                    value={sizeOption}
                    onChange={(event) => changeSizeOption(event.target.value as CardSizeOption)}
                    disabled={isProcessing}
                  >
                    {CARD_SIZE_PRESETS.map((preset) => (
                      <option key={preset.id} value={preset.id}>{preset.label}</option>
                    ))}
                    <option value="custom">自定义长宽</option>
                  </select>
                </div>
                {sizeOption === "custom" && (
                  <div className="dimension-pair" role="group" aria-label="自定义卡牌长宽">
                    <label className={`mm-field ${customWidthInvalid ? "has-error" : ""}`}>
                      <span>宽</span>
                      <input
                        type="number"
                        inputMode="decimal"
                        step="0.5"
                        min={LAYOUT_LIMITS.minCardWidthMm}
                        max={LAYOUT_LIMITS.maxCardWidthMm}
                        value={customWidthInput}
                        onChange={(event) => changeCustomWidth(event.target.value)}
                        onBlur={() => setCustomWidthInput(formatMillimetres(layoutSettings.cardWidthMm))}
                        disabled={isProcessing}
                        aria-label="自定义卡牌宽度（毫米）"
                        aria-invalid={customWidthInvalid}
                      />
                      <span>mm</span>
                    </label>
                    <span className="mm-times" aria-hidden="true">×</span>
                    <label className={`mm-field ${customHeightInvalid ? "has-error" : ""}`}>
                      <span>高</span>
                      <input
                        type="number"
                        inputMode="decimal"
                        step="0.5"
                        min={LAYOUT_LIMITS.minCardHeightMm}
                        max={LAYOUT_LIMITS.maxCardHeightMm}
                        value={customHeightInput}
                        onChange={(event) => changeCustomHeight(event.target.value)}
                        onBlur={() => setCustomHeightInput(formatMillimetres(layoutSettings.cardHeightMm))}
                        disabled={isProcessing}
                        aria-label="自定义卡牌高度（毫米）"
                        aria-invalid={customHeightInvalid}
                      />
                      <span>mm</span>
                    </label>
                  </div>
                )}
                <label className={`mm-field gap-field ${gapInvalid ? "has-error" : ""}`}>
                  <span>间距</span>
                  <input
                    type="number"
                    inputMode="decimal"
                    step="0.5"
                    min={LAYOUT_LIMITS.minGapMm}
                    max={LAYOUT_LIMITS.maxGapMm}
                    value={gapInput}
                    onChange={(event) => changeGap(event.target.value)}
                    onBlur={() => setGapInput(formatMillimetres(layoutSettings.gapMm))}
                    disabled={isProcessing}
                    aria-label="卡与卡的间距（毫米）"
                    aria-invalid={gapInvalid}
                  />
                  <span>mm</span>
                </label>
              </div>
              {!layoutInputsValid && (
                <p className="layout-error" role="alert">
                  输入超出范围：宽 {LAYOUT_LIMITS.minCardWidthMm}–{LAYOUT_LIMITS.maxCardWidthMm} mm，高 {LAYOUT_LIMITS.minCardHeightMm}–{LAYOUT_LIMITS.maxCardHeightMm} mm，间距 {LAYOUT_LIMITS.minGapMm}–{LAYOUT_LIMITS.maxGapMm} mm。离开输入框会恢复上次可用值。
                </p>
              )}
            </section>

            <div className="consent-row">
              <label className="check-label">
                <input
                  type="checkbox"
                  checked={agreed}
                  onChange={(event) => setAgreed(event.target.checked)}
                  disabled={isProcessing}
                />
                <span className="check-box" aria-hidden="true"><IconCheck size={14} /></span>
                <span>素材由本人合法使用，仅作个人打印。</span>
              </label>
              <button type="button" className="inline-link" onClick={() => setShowTerms(true)}>查看使用提示</button>
            </div>

            <button
              type="button"
              className={`generate-button ${isProcessing ? "is-working" : ""} ${outputs ? "has-output" : ""}`}
              onClick={() => void handleGenerate()}
              disabled={isProcessing || rows.length === 0 || !agreed || !layoutInputsValid}
            >
              {isProcessing && <span className="spinner light-spinner" aria-hidden="true" />}
              <span>
                {isProcessing
                  ? progress?.phase === "images"
                    ? "正在本机识别卡图…"
                    : progress?.phase === "docx"
                      ? "正在排版 Word…"
                      : "正在绘制 PDF…"
                  : outputs
                    ? "重新生成"
                    : "生成打印稿"}
              </span>
            </button>
            {rows.length > 0 && (
              <p className="under-button">
                {!layoutInputsValid
                  ? "请先把尺寸或间距修正到允许范围。"
                  : !agreed
                  ? "勾选上方确认后即可生成。"
                  : outputs
                    ? `已排好 ${outputs.pages} 页；增删图片、改单张份数或布局后需重新生成。`
                    : `当前 ${validRows.length} 款，共 ${totalCopies} 张，将排成 ${Math.max(previewLayout.length, 0)} 页。`}
              </p>
            )}
          </section>

          <aside className="inspector" ref={inspectorRef} aria-label="印前检查与下载">
            <div className="inspector-head">
              <div className="inspector-title">印前检查</div>
<span className="local-chip"><IconShield size={14} /> 手动图片不上传</span>
            </div>

            {progress && (
              <div className="progress-card" role="status" aria-live="polite">
                <div className="progress-top">
                  <span>{progress.phase === "images"
                    ? `正在识别第 ${progress.current} / ${progress.total} 张`
                    : progress.phase === "docx"
                      ? "正在写入 Word 打印稿"
                      : "正在绘制 PDF 打印稿"}</span>
                  {progress.phase === "images" && <strong>{progressPercent}%</strong>}
                </div>
                <div
                  className={`progress-track ${progress.phase === "images" ? "" : "is-indeterminate"}`}
                  role="progressbar"
                  aria-valuemin={0}
                  aria-valuemax={100}
                  aria-valuenow={progress.phase === "images" ? progressPercent : undefined}
                  aria-label="生成进度"
                >
                  <span style={{ width: `${progressPercent}%` }} />
                </div>
              </div>
            )}

            <div className="metrics">
              <div><span>卡图款数</span><strong>{validRows.length}</strong></div>
              <div><span>总打印张数</span><strong>{totalCopies}</strong></div>
              <div><span>预计页数</span><strong>{previewLayout.length || "—"}</strong></div>
            </div>

            <div className="sheet-stage">
              <div className={`sheet ${validRows.length === 0 ? "is-empty" : ""}`} aria-label={`第 ${currentPreviewPage + 1} 页打印预览，共 ${previewLayout.length} 页`}>
                <div className="sheet-grid">
                  {Array.from({ length: previewGrid.slotsPerPage }, (_, slotIndex) => {
                    const placement = placementBySlot.get(slotIndex);
                    const cardRow = placement ? validRows[placement.cardIndex] : undefined;
                    const source = cardRow ? cardRow.result?.previewUrl ?? cardRow.previewUrl : null;
                    const columnIndex = slotIndex % previewGrid.columns;
                    const rowIndex = Math.floor(slotIndex / previewGrid.columns);
                    const leftMm = previewGrid.leftMm + columnIndex * (previewGrid.cardWidthMm + previewGrid.gapMm);
                    const topMm = previewGrid.topMm + rowIndex * (previewGrid.cardHeightMm + previewGrid.gapMm);
                    const slotStyle = {
                      left: `${(leftMm / PAGE.widthMm) * 100}%`,
                      top: `${(topMm / PAGE.heightMm) * 100}%`,
                      width: `${(previewGrid.cardWidthMm / PAGE.widthMm) * 100}%`,
                      height: `${(previewGrid.cardHeightMm / PAGE.heightMm) * 100}%`,
                    };
                    return (
                      <div className={`sheet-cell ${cardRow ? "is-filled" : ""}`} key={slotIndex} style={slotStyle}>
                        {cardRow && source ? (
                          <img src={source} alt="" draggable={false} />
                        ) : (
                          <span className="ghost-number" aria-hidden="true">{String(slotIndex + 1).padStart(2, "0")}</span>
                        )}
                      </div>
                    );
                  })}
                </div>
              </div>
            </div>
            <div className="sheet-meta">
              <span>
                A4 竖版 · {previewGrid.columns} × {previewGrid.rows} 张/页 · 卡位 {formatMillimetres(layoutSettings.cardWidthMm)} × {formatMillimetres(layoutSettings.cardHeightMm)} mm · 间距 {formatMillimetres(layoutSettings.gapMm)} mm
              </span>
              {previewLayout.length > 1 && (
                <div className="page-switcher" aria-label="切换预览页">
                  <button
                    type="button"
                    onClick={() => setPreviewPage(Math.max(0, currentPreviewPage - 1))}
                    disabled={currentPreviewPage <= 0}
                    aria-label="上一页预览"
                  >
                    <IconArrowLeft size={15} />
                  </button>
                  <span>{currentPreviewPage + 1} / {previewLayout.length}</span>
                  <button
                    type="button"
                    onClick={() => setPreviewPage(Math.min(previewLayout.length - 1, currentPreviewPage + 1))}
                    disabled={currentPreviewPage >= previewLayout.length - 1}
                    aria-label="下一页预览"
                  >
                    <IconArrowRight size={15} />
                  </button>
                </div>
              )}
              {previewLayout.length === 1 && <span>第 1 / 1 页</span>}
            </div>

            {!(compactLayout && outputs) && (outputs || progress || operationError || runComplete) && (
            <div className="output-area">
              {outputs ? (
                <OutputPanel outputs={outputs} failedCount={failedCount} onDownload={downloadFile} />
              ) : progress ? (
                <div className="output-placeholder busy-placeholder">
                  <span className="spinner" aria-hidden="true" />
                  <div><strong>请稍等，不要关闭页面</strong><p>正在本机完成全部处理，请保持页面打开。</p></div>
                </div>
              ) : operationError ? (
                <div className="output-placeholder error-placeholder" role="alert">
                  <IconAlert size={22} />
                  <div><strong>这次没有生成成功</strong><p>{operationError}</p></div>
                </div>
              ) : runComplete ? (
                <div className="output-placeholder error-placeholder" role="alert">
                  <IconAlert size={22} />
                  <div><strong>没有可排版的卡图</strong><p>请按红色提示换一张清晰的官方宣传图或游戏截图，或先裁好再上传。</p></div>
                </div>
              ) : null}
            </div>
            )}
          </aside>
        </div>

      </main>

      <section className="video-resource" aria-labelledby="video-title">
        <a
          className="video-cover"
          href={VIDEO_URL}
          target="_blank"
          rel="noopener noreferrer"
          aria-label="在哔哩哔哩观看：手机一键完成tcg打印排版"
        >
          <img
            src="./brand/video-cover.jpg"
            width={1920}
            height={1080}
            decoding="async"
            alt="视频封面：卡图打印助手把多张卡图自动排成 A4，Word 和 PDF 都能下载"
          />
        </a>
        <div className="video-copy">
          <p className="video-kicker">视频演示 <span>·</span> 哔哩哔哩</p>
          <h2 className="video-title" id="video-title">
            <a href={VIDEO_URL} target="_blank" rel="noopener noreferrer">
              手机一键完成tcg打印排版
              <IconArrowRight size={18} />
            </a>
          </h2>
          <div className="creator-links" aria-label="作者账号">
            <a className="creator-button" href={BILIBILI_ACCOUNT_URL} target="_blank" rel="noopener noreferrer">
              <IconBilibili size={17} />
              <span>B站账号</span>
              <span className="creator-name">不__之身</span>
            </a>
            <a className="creator-button" href={GITHUB_ACCOUNT_URL} target="_blank" rel="noopener noreferrer">
              <IconGitHub size={17} />
              <span>GitHub账号</span>
              <span className="creator-name creator-id">1727538613</span>
            </a>
          </div>
        </div>
      </section>

      <footer className="site-footer">
        <span>卡图打印助手 <span className="dot">·</span> v0.12.0</span>
        <span><strong className="site-credit">网站制作者：at</strong><span className="dot">·</span>仅作个人合法打印</span>
      </footer>

      <TermsDialog open={showTerms} onClose={() => setShowTerms(false)} />
    </div>
  );
}

export default App;
