"use strict";

const fs = require("fs");
const path = require("path");
const { requireArg, request } = require("./client");

const AI_READABLE_IMAGE_EXTENSIONS = new Set([".jpg", ".jpeg", ".png", ".gif", ".webp"]);
const IMAGE_EXTENSIONS = new Set([
  ".jpg", ".jpeg", ".png", ".gif", ".webp", ".bmp", ".svg", ".tif", ".tiff"
]);

function safeFilename(name, fallback = "attachment") {
  const text = String(name || fallback);
  const base = path.basename(text).replace(/[\\/:*?"<>|\x00-\x1f]/g, "_").trim();
  return base || fallback;
}

function getAttachmentFilename(attachment, fallback = "attachment") {
  return attachment?.filename || attachment?.name || fallback;
}

function getAttachmentExtension(attachment) {
  return path.extname(getAttachmentFilename(attachment, "")).toLowerCase();
}

function isImageAttachment(attachment) {
  const contentType = String(attachment?.content_type || "").toLowerCase();
  if (contentType.startsWith("image/")) return true;
  return IMAGE_EXTENSIONS.has(getAttachmentExtension(attachment));
}

function isAiReadableImageAttachment(attachment) {
  const contentType = String(attachment?.content_type || "").toLowerCase();
  if (["image/jpeg", "image/jpg", "image/png", "image/gif", "image/webp"].includes(contentType)) {
    return true;
  }
  return AI_READABLE_IMAGE_EXTENSIONS.has(getAttachmentExtension(attachment));
}

function formatAttachmentList(attachments) {
  if (!attachments?.length) return "No attachments.";

  return attachments.map((attachment) => {
    const id = attachment.id ?? "-";
    const filename = getAttachmentFilename(attachment, "-");
    const contentType = attachment.content_type || "-";
    const filesize = attachment.filesize ?? "-";
    const author = attachment.author?.name || "-";
    const createdOn = attachment.created_on || "-";
    const isImage = isImageAttachment(attachment);
    const aiReadableImage = isAiReadableImageAttachment(attachment);

    return [
      `- id: ${id}`,
      `  filename: ${filename}`,
      `  content_type: ${contentType}`,
      `  filesize: ${filesize}`,
      `  author: ${author}`,
      `  created_on: ${createdOn}`,
      `  is_image: ${isImage ? "true" : "false"}`,
      `  ai_readable_image: ${aiReadableImage ? "true" : "false"}`,
      ...(attachment.id !== undefined ? [`  download: attachment-download --attachment-id=${attachment.id}`] : []),
    ].join("\n");
  }).join("\n\n");
}

async function downloadAttachment(args) {
  requireArg(args, "attachment_id");
  const { data, headers } = await request(
    "GET",
    `/attachments/download/${args.attachment_id}/`,
    { raw: true }
  );

  let filename = `attachment_${args.attachment_id}`;
  const contentDisposition = headers.get("content-disposition");
  const match = contentDisposition?.match(/filename="?([^";]+)"?/i);
  if (match?.[1]) {
    filename = safeFilename(match[1], filename);
  }

  const outputPath = args.output
    ? path.resolve(args.output)
    : path.resolve(process.cwd(), filename);
  fs.mkdirSync(path.dirname(outputPath), { recursive: true });
  fs.writeFileSync(outputPath, data, { flag: "wx", mode: 0o600 });

  return {
    attachment_id: args.attachment_id,
    file_path: outputPath,
    bytes: data.length,
  };
}

async function downloadIssueImages(args) {
  requireArg(args, "issue_id");
  const response = await request("GET", `/issues/${args.issue_id}.json`, {
    query: { include: "attachments" },
  });
  const attachments = response.issue?.attachments || [];
  const imageAttachments = attachments.filter((attachment) => attachment?.id && isImageAttachment(attachment));
  const outputDir = args.output_dir
    ? path.resolve(args.output_dir)
    : path.resolve(process.cwd(), ".cache/skills/redmine/issues", String(args.issue_id), "images");

  fs.mkdirSync(outputDir, { recursive: true });

  const images = [];
  for (const attachment of imageAttachments) {
    const originalFilename = getAttachmentFilename(attachment, `image_${attachment.id}`);
    const filename = safeFilename(`${attachment.id}_${originalFilename}`, `image_${attachment.id}`);
    const outputPath = path.join(outputDir, filename);
    const downloaded = await downloadAttachment({
      attachment_id: attachment.id,
      output: outputPath,
    });

    images.push({
      attachment_id: attachment.id,
      filename: originalFilename,
      content_type: attachment.content_type || "-",
      filesize: attachment.filesize ?? "-",
      file_path: downloaded.file_path,
      bytes: downloaded.bytes,
      is_image: true,
      ai_readable_image: isAiReadableImageAttachment(attachment),
    });
  }

  return {
    issue_id: args.issue_id,
    output_dir: outputDir,
    total_attachments: attachments.length,
    total_images: images.length,
    images,
  };
}

module.exports = {
  formatAttachmentList,
  downloadAttachment,
  downloadIssueImages,
};
