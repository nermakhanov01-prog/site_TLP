import fs from "node:fs";
import path from "node:path";
import { site } from "@/lib/site";
import type { PdfLocale } from "./types";

if (typeof window !== "undefined") {
  throw new Error("src/core/pdf/branding.ts is server-only");
}

/**
 * Brand colors reconciled directly with `src/app/globals.css`.
 */
export const PDF_COLORS = {
  navy: "#0B1C39",
  navyDeep: "#071428",
  navySoft: "#132849",
  gold: "#C4A35A",
  goldLight: "#D4B978",
  goldDim: "#9A7D3F",
  white: "#FFFFFF",
  paper: "#FBFAF7",
  ivory: "#F7F5F0",
  tableAlt: "#F6F5F1",
  ink: "#152033",
  muted: "#5C6575",
  line: "#E6E2D8",
  danger: "#991B1B",
  dangerBg: "#FEF2F2",
  dangerBorder: "#FECACA",
  warning: "#92400E",
  warningBg: "#FFFBEB",
  warningBorder: "#FDE68A",
} as const;

export const PDF_FONTS_DIR = path.resolve(
  process.cwd(),
  "src",
  "assets",
  "fonts",
  "pdf"
);

export const PDF_LOGO_PATH = path.resolve(process.cwd(), "public", "logo.jpg");

export const PDF_FONT_FILES = {
  NotoSans: {
    normal: path.join(PDF_FONTS_DIR, "NotoSans-Regular.ttf"),
    bold: path.join(PDF_FONTS_DIR, "NotoSans-Bold.ttf"),
    italics: path.join(PDF_FONTS_DIR, "NotoSans-Italic.ttf"),
    bolditalics: path.join(PDF_FONTS_DIR, "NotoSans-BoldItalic.ttf"),
  },
  NotoSerif: {
    normal: path.join(PDF_FONTS_DIR, "NotoSerif-Regular.ttf"),
    bold: path.join(PDF_FONTS_DIR, "NotoSerif-Bold.ttf"),
    italics: path.join(PDF_FONTS_DIR, "NotoSerif-Regular.ttf"),
    bolditalics: path.join(PDF_FONTS_DIR, "NotoSerif-Bold.ttf"),
  },
} as const;

const ALLOWED_LOCAL_ASSET_PATHS = new Set<string>([
  PDF_LOGO_PATH,
  ...Object.values(PDF_FONT_FILES).flatMap((family) => Object.values(family)),
]);

export function isWhitelistedPdfAssetPath(candidatePath: string): boolean {
  const resolved = path.resolve(candidatePath);
  return ALLOWED_LOCAL_ASSET_PATHS.has(resolved);
}

let cachedLogoDataUrl: string | null | undefined;

export function getCompanyLogoDataUrl(): string | null {
  if (cachedLogoDataUrl !== undefined) return cachedLogoDataUrl;
  try {
    if (!fs.existsSync(PDF_LOGO_PATH)) {
      cachedLogoDataUrl = null;
      return null;
    }
    const bytes = fs.readFileSync(PDF_LOGO_PATH);
    cachedLogoDataUrl = `data:image/jpeg;base64,${bytes.toString("base64")}`;
    return cachedLogoDataUrl;
  } catch {
    cachedLogoDataUrl = null;
    return null;
  }
}

export type PdfCompanyBrand = {
  name: string;
  phoneDisplay: string;
  email: string;
  address: string;
  city: string;
  domainDisplay: string;
  logoDataUrl: string | null;
};

export function getCompanyBranding(
  locale: PdfLocale,
  includeLogo: boolean
): PdfCompanyBrand {
  return {
    name: site.name,
    phoneDisplay: site.phoneDisplay,
    email: site.email,
    address: site.address[locale],
    city: site.city[locale],
    domainDisplay: site.domain.replace(/^https?:\/\//, ""),
    logoDataUrl: includeLogo ? getCompanyLogoDataUrl() : null,
  };
}
