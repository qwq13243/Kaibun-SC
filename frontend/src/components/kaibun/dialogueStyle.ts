export type BoxMode = "character_color" | "color" | "image" | "none";
export type ImageFit = "fill" | "contain" | "cover";
export type NameBgMode = "character_color" | "color" | "image" | "none";
export type TextLanguage = "zh" | "ja" | "both";
export type TextAlign = "left" | "center" | "right";
export type TextColorMode = "fixed" | "character_color";

export type DialogueBoxConfig = {
  mode: BoxMode;
  color: string;
  opacity: number;
  image?: string | null;
  imageUrl?: string | null;
  imageFit: ImageFit;
  x: number;
  y: number;
  width: number;
  height: number;
  borderRadius: number;
  borderColor: string;
  borderWidth: number;
  paddingTop: number;
  paddingRight: number;
  paddingBottom: number;
  paddingLeft: number;
};

export type NameplateConfig = {
  show: boolean;
  x: number;
  y: number;
  paddingX: number;
  paddingY: number;
  borderRadius: number;
  bgMode: NameBgMode;
  bgColor: string;
  bgOpacity: number;
  image?: string | null;
  imageUrl?: string | null;
  textColor: string;
  fontSize: number;
  fontWeight: string;
  strokeColor: string;
  strokeWidth: number;
};

export type SubtitleTextConfig = {
  language: TextLanguage;
  fontFamily: string;
  fontSize: number;
  minFontSize: number;
  lineHeight: number;
  fontWeight: string;
  align: TextAlign;
  colorMode: TextColorMode;
  color: string;
  secondaryColor: string;
  strokeColor: string;
  strokeWidth: number;
  shadow: boolean;
};

export type DialogueTheme = {
  id: string;
  name: string;
  builtin?: boolean;
  locked?: boolean;
  enabled: boolean;
  box: DialogueBoxConfig;
  nameplate: NameplateConfig;
  text: SubtitleTextConfig;
};

export type FontPreset = {
  id: string;
  label: string;
  family: string;
};

export type DialogueThemesPayload = {
  default_theme_id: string;
  shiny_assets_ready?: boolean;
  fonts: FontPreset[];
  themes: DialogueTheme[];
};

export function hexWithOpacity(hex: string | undefined | null, opacity: number): string {
  const clean = typeof hex === "string" && /^#[0-9a-fA-F]{6}$/.test(hex) ? hex : "#242731";
  const r = parseInt(clean.slice(1, 3), 16);
  const g = parseInt(clean.slice(3, 5), 16);
  const b = parseInt(clean.slice(5, 7), 16);
  const a = Math.max(0, Math.min(1, Number.isFinite(opacity) ? opacity : 0.8));
  return `rgba(${r}, ${g}, ${b}, ${a})`;
}

export function resolveSubtitleLines(
  theme: DialogueTheme,
  zh: string,
  ja: string,
): { primary: string; secondary: string | null; primaryLang: "ja" | "zh-Hans" } {
  const lang = theme.text.language || "zh";
  if (lang === "zh" && theme.id === "shiny-colors") return { primary: zh, secondary: null, primaryLang: "zh-Hans" };
  if (lang === "ja" && ja) return { primary: ja, secondary: null, primaryLang: "ja" };
  if (lang === "both" && ja && zh && ja !== zh) {
    return { primary: zh, secondary: ja, primaryLang: "zh-Hans" };
  }
  return { primary: zh || ja || "", secondary: null, primaryLang: zh ? "zh-Hans" : "ja" };
}

export type ComputedDialogueCss = {
  visible: boolean;
  boxStyle: Record<string, string>;
  boxImageUrl: string | null;
  boxImageStyle: Record<string, string>;
  showNameplate: boolean;
  nameplateStyle: Record<string, string>;
  nameplateLang?: "ja" | "zh-Hans";
  nameplateImageUrl: string | null;
  primaryTextStyle: Record<string, string>;
  secondaryTextStyle: Record<string, string>;
};

export function computeDialogueCss(theme: DialogueTheme, speakerColor?: string | null, primaryLang?: "ja" | "zh-Hans"): ComputedDialogueCss {
  const validColor = speakerColor && /^#[0-9a-fA-F]{6}$/.test(speakerColor) ? speakerColor : null;
  const charColor = validColor ?? "#324d74";
  if (!theme.enabled) {
    return {
      visible: false,
      boxStyle: { display: "none" },
      boxImageUrl: null,
      boxImageStyle: {},
      showNameplate: false,
      nameplateStyle: { display: "none" },
      nameplateImageUrl: null,
      primaryTextStyle: {},
      secondaryTextStyle: {},
    };
  }

  const b = theme.box;
  const np = theme.nameplate;
  const tx = theme.text;
  const hasYuanti = tx.fontFamily.includes("ShinyYuanti");
  const japaneseFamily = hasYuanti ? tx.fontFamily.replace("'ShinyYuanti', ", "") : tx.fontFamily;
  const chineseFamily = !hasYuanti && tx.fontFamily.includes("ShinyHumming")
    ? "'Microsoft YaHei', 'PingFang SC', 'Noto Sans CJK SC', sans-serif"
    : tx.fontFamily;
  const nameplateLang = hasYuanti && primaryLang === "zh-Hans" ? "zh-Hans" : tx.fontFamily.includes("ShinyHumming") ? "ja" : undefined;

  const boxBg =
    b.mode === "none"
      ? "transparent"
      : b.mode === "image" && b.imageUrl
        ? "transparent"
        : b.mode === "character_color"
          ? hexWithOpacity(charColor, b.opacity)
          : hexWithOpacity(b.color, b.opacity);

  const boxStyle: Record<string, string> = {
    position: "absolute",
    left: `${b.x}%`,
    top: `${b.y}%`,
    width: `${b.width}%`,
    height: `${b.height}%`,
    backgroundColor: boxBg,
    borderRadius: `${b.borderRadius}px`,
    border: b.borderWidth > 0 && b.mode !== "none" ? `${b.borderWidth}px solid ${b.borderColor}` : "none",
    padding: `${b.paddingTop}px ${b.paddingRight}px ${b.paddingBottom}px ${b.paddingLeft}px`,
    boxSizing: "border-box",
    overflow: "hidden",
    display: "flex",
    flexDirection: "column",
    justifyContent: tx.align === "center" ? "center" : "flex-start",
  };

  const boxImageUrl = b.mode === "image" && b.imageUrl ? b.imageUrl : null;
  const boxImageStyle: Record<string, string> = {
    position: "absolute",
    inset: "0",
    width: "100%",
    height: "100%",
    objectFit: b.imageFit || "fill",
    opacity: String(b.opacity),
    pointerEvents: "none",
    zIndex: "0",
  };

  const npBg =
    np.bgMode === "none"
      ? "transparent"
      : np.bgMode === "image" && np.imageUrl
        ? "transparent"
        : np.bgMode === "character_color"
          ? hexWithOpacity(charColor, np.bgOpacity)
          : hexWithOpacity(np.bgColor, np.bgOpacity);

  const nameplateStyle: Record<string, string> = {
    position: "absolute",
    left: `${np.x}%`,
    top: `${np.y}%`,
    padding: `${np.paddingY}px ${np.paddingX}px`,
    borderRadius: `${np.borderRadius}px`,
    backgroundColor: npBg,
    color: np.textColor,
    fontFamily: nameplateLang === "ja" ? japaneseFamily : tx.fontFamily,
    fontSize: `${np.fontSize}px`,
    fontWeight: np.fontWeight,
    fontSynthesis: "none",
    lineHeight: "1.2",
    WebkitTextStroke: np.strokeWidth > 0 ? `${np.strokeWidth}px ${np.strokeColor}` : "0px transparent",
    paintOrder: "stroke fill",
    textShadow: tx.shadow ? "0 2px 4px rgba(0,0,0,0.8)" : "none",
    whiteSpace: "nowrap",
    overflow: "hidden",
    zIndex: "25",
  };

  const mainColor = tx.colorMode === "character_color" ? charColor : tx.color;
  const stroke = tx.strokeWidth > 0 ? `${tx.strokeWidth}px ${tx.strokeColor}` : "0px transparent";
  const shadow = tx.shadow ? "0 2px 4px rgba(0,0,0,0.85)" : "none";

  const primaryTextStyle: Record<string, string> = {
    position: "relative",
    zIndex: "1",
    fontFamily: primaryLang === "zh-Hans" ? chineseFamily : japaneseFamily,
    fontWeight: tx.fontWeight,
    fontSynthesis: "none",
    lineHeight: String(tx.lineHeight),
    textAlign: tx.align,
    color: mainColor,
    WebkitTextStroke: stroke,
    paintOrder: "stroke fill",
    textShadow: shadow,
    overflowWrap: "anywhere",
    wordBreak: "break-word",
    whiteSpace: "pre-wrap",
    margin: "0",
  };

  const secondaryTextStyle: Record<string, string> = {
    ...primaryTextStyle,
    fontFamily: japaneseFamily,
    color: tx.secondaryColor,
    opacity: "0.92",
    marginBottom: "6px",
  };

  return {
    visible: true,
    boxStyle,
    boxImageUrl,
    boxImageStyle,
    showNameplate: Boolean(np.show),
    nameplateStyle,
    nameplateLang,
    nameplateImageUrl: np.bgMode === "image" && np.imageUrl ? np.imageUrl : null,
    primaryTextStyle,
    secondaryTextStyle,
  };
}
