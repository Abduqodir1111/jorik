export async function compatibleImage(file: File) {
  if (file.type !== "image/webp") return file;
  const image = await createImageBitmap(file);
  try {
    const canvas = document.createElement("canvas");
    canvas.width = image.width;
    canvas.height = image.height;
    const context = canvas.getContext("2d");
    if (!context) throw new Error("Не удалось подготовить изображение.");
    context.drawImage(image, 0, 0);
    const bytes = await new Promise<Blob>((resolve, reject) => {
      canvas.toBlob(
        (blob) =>
          blob
            ? resolve(blob)
            : reject(new Error("Не удалось преобразовать изображение.")),
        "image/png",
      );
    });
    return new File([bytes], file.name.replace(/\.webp$/i, "") + ".png", {
      type: "image/png",
    });
  } finally {
    image.close();
  }
}
