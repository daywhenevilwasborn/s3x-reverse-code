import { useEffect, useState } from 'react';
import { createRoot } from 'react-dom/client';
import '../components/Title/title.css';
import { TitleScreen } from '../components/Title/TitleScreen';
import { preloadPhotoLogo } from '../components/Title/logo';

// The title screen (npm run preview:web -> /src/renderer/dev/title-demo.html): a pretend boot fills the bar in a few
// uneven steps, as a real one would; when it is full, any key (or a click) sends the logo into the black hole, a click
// on the Earth sends it into the Earth; then a stand-in for what opens, with a way back to the title.
function Demo() {
  const [progress, setProgress] = useState(0);
  const [inside, setInside] = useState<'hole' | 'earth' | null>(null);
  const [round, setRound] = useState(0);
  useEffect(() => {
    if (progress >= 1) return;
    const t = window.setTimeout(() => setProgress((p) => Math.min(1, p + 0.08 + Math.random() * 0.14)), 350 + Math.random() * 500);
    return () => window.clearTimeout(t);
  }, [progress]);
  if (inside)
    return (
      <div className="demo-inside">
        <div>{inside === 'earth' ? 'S3X' : 'REVERSE'}</div>
        <small>{inside === 'earth' ? '(through the Earth: here the site opens)' : '(through the black hole: here the app opens)'}</small>
        <button
          onClick={() => {
            setInside(null);
            setRound((r) => r + 1);
          }}
        >
          back to the title
        </button>
      </div>
    );
  return <TitleScreen key={round} progress={progress} onEnter={(target) => setInside(target)} />;
}

// ?logo=photo: the logo built from the logo photo (27.11, on trial) in place of the extruded SVG
const photo = new URLSearchParams(location.search).get('logo') === 'photo';
void (photo ? preloadPhotoLogo() : Promise.resolve()).then(() => createRoot(document.getElementById('root')!).render(<Demo />));
