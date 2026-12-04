import React, { useEffect, useState } from 'react';
import { DEFAULT_ROBOT_BRIGHTNESS } from '../constants';
import { getNextoThumbnail } from '../utils/nextoModel';

interface NextoLogoProps {
  className?: string;
  brightness?: number;
}

const readStoredBrightness = (): number => {
  try {
    const val = localStorage.getItem('nexto_robot_brightness_v2');
    if (val) {
      const parsed = Number(val);
      if (!Number.isNaN(parsed)) return parsed;
    }
  } catch {
    // ignore storage errors
  }
  return DEFAULT_ROBOT_BRIGHTNESS;
};

const NextoLogo: React.FC<NextoLogoProps> = ({ className = 'h-12 w-12', brightness }) => {
  const [effectiveBrightness, setEffectiveBrightness] = useState<number>(
    brightness ?? readStoredBrightness(),
  );
  const [thumbUrl, setThumbUrl] = useState<string | null>(null);

  useEffect(() => {
    if (brightness !== undefined) {
      setEffectiveBrightness(brightness);
    }
  }, [brightness]);

  useEffect(() => {
    const onBrightnessEvent = (e: Event) => {
      const custom = e as CustomEvent<number>;
      if (typeof custom.detail === 'number') {
        setEffectiveBrightness(custom.detail);
      }
    };
    window.addEventListener('nexto-brightness-change', onBrightnessEvent);
    return () => window.removeEventListener('nexto-brightness-change', onBrightnessEvent);
  }, []);

  useEffect(() => {
    let active = true;
    getNextoThumbnail(effectiveBrightness)
      .then((url) => {
        if (active) setThumbUrl(url);
      })
      .catch((err) => {
        console.error('Thumbnail render error:', err);
      });
    return () => {
      active = false;
    };
  }, [effectiveBrightness]);

  return (
    <div
      className={`flex-shrink-0 flex items-center justify-center ${className}`}
      aria-label="Nexto 3D Robot"
    >
      {thumbUrl ? (
        <img
          src={thumbUrl}
          alt="Nexto Robot"
          className="w-full h-full object-contain select-none pointer-events-none"
        />
      ) : (
        <div className="w-3/4 h-3/4 rounded-lg bg-sky-200/40 animate-pulse" />
      )}
    </div>
  );
};

export default NextoLogo;
