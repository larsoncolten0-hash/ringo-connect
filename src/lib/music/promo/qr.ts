import QRCode from "qrcode";

// The flyer's QR code, generated LOCALLY with the `qrcode` package already in the project (no third-party QR service ever sees the link). Black modules on a white plate with a 4-module
// quiet zone (the QR standard's minimum), at an exact whole number of pixels per module so every module is crisp and the code scans reliably from a downloaded PNG.
export type QrAsset = { dataUrl: string; size: number; modules: number };

export async function qrAsset(text: string, targetPx: number): Promise<QrAsset> {
  const modules = QRCode.create(text, { errorCorrectionLevel: "M" }).modules.size;
  const scale = Math.max(3, Math.round(targetPx / (modules + 8)));
  const dataUrl = await QRCode.toDataURL(text, { errorCorrectionLevel: "M", margin: 4, scale, color: { dark: "#111111", light: "#ffffff" } });
  return { dataUrl, size: (modules + 8) * scale, modules };
}
