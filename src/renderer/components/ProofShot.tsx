import { useState } from 'react';
import { ru } from '@renderer/i18n/ru';

/** The picture of the fault a letter is about: small, so the letter and its buttons stay in view; a click makes it big. */
export function ProofShot({ photo }: { photo: { image: string; caption: string } | null | undefined }) {
  const [big, setBig] = useState(false);
  if (!photo) return null;
  const t = ru.proofShot;
  return (
    <figure className={`proofshot${big ? ' proofshot--big' : ''}`}>
      <button type="button" className="proofshot__open" aria-pressed={big} title={big ? t.smaller : t.bigger} onClick={() => setBig((x) => !x)}>
        <img src={photo.image} alt={photo.caption} />
      </button>
      <figcaption className="dim">
        {t.seen} · {photo.caption}
      </figcaption>
    </figure>
  );
}
