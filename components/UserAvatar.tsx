import React, { useState, useEffect } from 'react';

const SAFE_DATA_IMAGE_RE = /^data:image\/(?:png|jpeg|webp|gif);base64,[A-Za-z0-9+/=]+$/;

export function isSafeAvatarUrl(src?: string | null): src is string {
  if (!src || typeof src !== 'string') return false;
  const trimmed = src.trim();
  if (SAFE_DATA_IMAGE_RE.test(trimmed)) return true;
  try {
    const parsed = new URL(trimmed);
    return parsed.protocol === 'https:';
  } catch {
    return false;
  }
}

export function getUserInitials(name?: string | null, username?: string | null): string {
  const source = (name || username || '').trim();
  if (!source) return '';
  const parts = source.split(/\s+/).filter(Boolean);
  if (parts.length >= 2) {
    return `${parts[0][0]}${parts[parts.length - 1][0]}`.toUpperCase();
  }
  return source.slice(0, 2).toUpperCase();
}

interface UserAvatarProps {
  className?: string;
  src?: string | null;
  name?: string | null;
  username?: string | null;
  textClassName?: string;
}

const UserAvatar: React.FC<UserAvatarProps> = ({
  className = 'h-8 w-8',
  src,
  name,
  username,
  textClassName = 'text-xs',
}) => {
  const [imgError, setImgError] = useState(false);

  useEffect(() => {
    setImgError(false);
  }, [src]);

  if (isSafeAvatarUrl(src) && !imgError) {
    return (
      <img
        src={src}
        alt={name || username || 'Profile'}
        onError={() => setImgError(true)}
        className={`flex-shrink-0 ${className} rounded-full object-cover border border-slate-200 bg-slate-100`}
      />
    );
  }

  const initials = getUserInitials(name, username);
  if (initials) {
    return (
      <div
        className={`flex-shrink-0 ${className} rounded-full bg-gradient-to-br from-blue-500 to-sky-600 text-white font-semibold flex items-center justify-center select-none shadow-sm ${textClassName}`}
      >
        {initials}
      </div>
    );
  }

  return (
    <div
      className={`flex-shrink-0 ${className} rounded-full bg-slate-200 flex items-center justify-center border border-slate-300`}
    >
      <svg
        xmlns="http://www.w3.org/2000/svg"
        className="h-1/2 w-1/2 text-slate-600"
        viewBox="0 0 20 20"
        fill="currentColor"
      >
        <path
          fillRule="evenodd"
          d="M10 9a3 3 0 100-6 3 3 0 000 6zm-7 9a7 7 0 1114 0H3z"
          clipRule="evenodd"
        />
      </svg>
    </div>
  );
};

export default UserAvatar;
