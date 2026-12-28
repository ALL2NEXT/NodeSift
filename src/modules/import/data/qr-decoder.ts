let decoderPromise: Promise<typeof import("jsqr")> | null = null;

export async function decodeQrFromImage(
  source: CanvasImageSource,
  sourceWidth: number,
  sourceHeight: number,
  canvas: HTMLCanvasElement,
  maxSide: number,
): Promise<string | null> {
  if (sourceWidth <= 0 || sourceHeight <= 0) return null;
  const scale = Math.min(1, maxSide / Math.max(sourceWidth, sourceHeight));
  const width = Math.max(1, Math.round(sourceWidth * scale));
  const height = Math.max(1, Math.round(sourceHeight * scale));
  if (canvas.width !== width) canvas.width = width;
  if (canvas.height !== height) canvas.height = height;
  const context = canvas.getContext("2d", { willReadFrequently: true });
  if (!context) throw new Error("无法创建二维码扫描画布");
  context.drawImage(source, 0, 0, width, height);
  const image = context.getImageData(0, 0, width, height);
  const { default: jsQR } = await (decoderPromise ??= import("jsqr"));
  return (
    jsQR(image.data, width, height, { inversionAttempts: "attemptBoth" })
      ?.data ?? null
  );
}
