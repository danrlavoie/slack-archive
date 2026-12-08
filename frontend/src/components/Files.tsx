import type { Message } from '@slack-archive/types';
import { getFileUrl } from '../api/slack';

interface FilesProps {
  message: Message;
  channelId: string;
}

export const Files = ({ message, channelId }: FilesProps) => {
  const { files } = message;

  if (!files?.length) return null;

  const fileElements = files
    // Without id/filetype there is no /static URL to link to — skip
    // such entries instead of rendering a broken one.
    .filter((file) => !!file.id && !!file.filetype)
    .map((file) => {
      const { thumb_1024, thumb_720, thumb_480, thumb_pdf } = file;
      const thumb = thumb_1024 || thumb_720 || thumb_480 || thumb_pdf;
      let src = getFileUrl(channelId, file.id!, file.filetype!);
      let href = src;

      if (file.mimetype?.startsWith("image")) {
        return (
          <a key={file.id} href={href} target="_blank" rel="noopener noreferrer">
            <img className="file" src={src} alt={file.name} />
          </a>
        );
      }

      if (file.mimetype?.startsWith("video")) {
        return <video key={file.id} controls src={src} />;
      }

      if (file.mimetype?.startsWith("audio")) {
        return <audio key={file.id} controls src={src} />;
      }

      // Non-media file with an archived thumbnail — swap the URL's
      // extension for the PNG thumbnail copy. Anchored to the end of the
      // path: a plain replace('.ext', '.png') would hit the first ".ext"
      // match anywhere in the URL (e.g. inside the file ID or channel).
      if (thumb) {
        href = file.url_private || href;
        src = src.replace(/\.[^.]+$/, ".png");

        return (
          <a key={file.id} href={href} target="_blank" rel="noopener noreferrer">
            <img className="file" src={src} alt={file.name} />
          </a>
        );
      }

      return (
        <a key={file.id} href={href} target="_blank" rel="noopener noreferrer">
          {file.name}
        </a>
      );
    });

  return <div className="files">{fileElements}</div>;
};
