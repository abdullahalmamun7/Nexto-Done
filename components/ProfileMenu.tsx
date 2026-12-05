import React, { useState, useRef, useEffect } from 'react';
import { Camera, ChevronDown, LogIn, LogOut, RefreshCw, Trash2, Upload, UserCheck } from 'lucide-react';
import { AnimatePresence, motion } from 'motion/react';
import UserAvatar, { isSafeAvatarUrl } from './UserAvatar';
import type { NextAccountUser } from './NextLoginModal';

interface ProfileMenuProps {
  user: NextAccountUser | null;
  avatarSrc: string | null;
  onAvatarChange: (newAvatarDataUrl: string | null) => void;
  onOpenLogin: () => void;
  onLogout: () => Promise<void> | void;
}

const ALLOWED_IMAGE_TYPES = new Set(['image/png', 'image/jpeg', 'image/webp', 'image/gif']);
const MAX_UPLOAD_BYTES = 8 * 1024 * 1024;
const AVATAR_SIZE_PX = 256;

const PRESET_AVATARS: Array<{ id: string; label: string; bg: [string, string]; symbol: string }> = [
  { id: 'sky', label: 'Sky', bg: ['#0ea5e9', '#2563eb'], symbol: 'N' },
  { id: 'emerald', label: 'Emerald', bg: ['#10b981', '#059669'], symbol: '★' },
  { id: 'slate', label: 'Slate', bg: ['#334155', '#0f172a'], symbol: '⚡' },
  { id: 'amber', label: 'Amber', bg: ['#f59e0b', '#ea580c'], symbol: '☀' },
];

function renderPresetToDataUrl(bg: [string, string], symbol: string): string {
  const canvas = document.createElement('canvas');
  canvas.width = AVATAR_SIZE_PX;
  canvas.height = AVATAR_SIZE_PX;
  const ctx = canvas.getContext('2d');
  if (!ctx) return '';

  const grad = ctx.createLinearGradient(0, 0, AVATAR_SIZE_PX, AVATAR_SIZE_PX);
  grad.addColorStop(0, bg[0]);
  grad.addColorStop(1, bg[1]);
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, AVATAR_SIZE_PX, AVATAR_SIZE_PX);

  ctx.fillStyle = '#ffffff';
  ctx.font = 'bold 116px system-ui, -apple-system, sans-serif';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText(symbol, AVATAR_SIZE_PX / 2, AVATAR_SIZE_PX / 2 + 6);

  return canvas.toDataURL('image/png');
}

async function processUploadedAvatar(file: File): Promise<string> {
  if (!ALLOWED_IMAGE_TYPES.has(file.type)) {
    throw new Error('Please choose a PNG, JPG, WebP, or GIF image.');
  }
  if (file.size > MAX_UPLOAD_BYTES) {
    throw new Error('Image must be smaller than 8 MB.');
  }

  const objectUrl = URL.createObjectURL(file);
  try {
    const img = await new Promise<HTMLImageElement>((resolve, reject) => {
      const el = new Image();
      el.onload = () => resolve(el);
      el.onerror = () => reject(new Error('Could not read the selected image.'));
      el.src = objectUrl;
    });

    const canvas = document.createElement('canvas');
    canvas.width = AVATAR_SIZE_PX;
    canvas.height = AVATAR_SIZE_PX;
    const ctx = canvas.getContext('2d');
    if (!ctx) {
      throw new Error('Image processing is unavailable in this browser.');
    }

    const side = Math.min(img.width, img.height);
    const sx = Math.max(0, (img.width - side) / 2);
    const sy = Math.max(0, (img.height - side) / 2);
    ctx.drawImage(img, sx, sy, side, side, 0, 0, AVATAR_SIZE_PX, AVATAR_SIZE_PX);

    const dataUrl = canvas.toDataURL('image/jpeg', 0.88);
    if (!isSafeAvatarUrl(dataUrl)) {
      throw new Error('Processed image format is unsupported.');
    }
    return dataUrl;
  } finally {
    URL.revokeObjectURL(objectUrl);
  }
}

export default function ProfileMenu({
  user,
  avatarSrc,
  onAvatarChange,
  onOpenLogin,
  onLogout,
}: ProfileMenuProps) {
  const [isOpen, setIsOpen] = useState(false);
  const [isProcessingPhoto, setIsProcessingPhoto] = useState(false);
  const [photoError, setPhotoError] = useState<string | null>(null);
  const containerRef = useRef<HTMLDivElement>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (!isOpen) return;
    const handleClickOutside = (e: MouseEvent) => {
      if (containerRef.current && !containerRef.current.contains(e.target as Node)) {
        setIsOpen(false);
      }
    };
    const handleEsc = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setIsOpen(false);
    };
    document.addEventListener('mousedown', handleClickOutside);
    document.addEventListener('keydown', handleEsc);
    return () => {
      document.removeEventListener('mousedown', handleClickOutside);
      document.removeEventListener('keydown', handleEsc);
    };
  }, [isOpen]);

  const handleFileSelected = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;

    setPhotoError(null);
    setIsProcessingPhoto(true);
    try {
      const processed = await processUploadedAvatar(file);
      onAvatarChange(processed);
    } catch (err) {
      setPhotoError(err instanceof Error ? err.message : 'Failed to update profile photo.');
    } finally {
      setIsProcessingPhoto(false);
    }
  };

  const handleSelectPreset = (bg: [string, string], symbol: string) => {
    setPhotoError(null);
    const dataUrl = renderPresetToDataUrl(bg, symbol);
    if (isSafeAvatarUrl(dataUrl)) {
      onAvatarChange(dataUrl);
    }
  };

  return (
    <div ref={containerRef} className="relative flex items-center">
      <input
        ref={fileInputRef}
        type="file"
        accept="image/png,image/jpeg,image/webp,image/gif"
        onChange={handleFileSelected}
        className="hidden"
        aria-label="Upload profile photo"
      />

      <button
        type="button"
        onClick={() => {
          setPhotoError(null);
          setIsOpen((prev) => !prev);
        }}
        className="flex items-center gap-1.5 pl-1 pr-2 py-1 rounded-full bg-slate-50 hover:bg-slate-100 border border-slate-200 transition-colors cursor-pointer relative shrink-0"
        aria-label="Open profile menu"
        aria-expanded={isOpen}
        title={user ? `${user.name} (@${user.username})` : 'Profile & Sign in'}
      >
        <div className="relative">
          <UserAvatar
            src={avatarSrc}
            name={user?.name}
            username={user?.username}
            className="w-8 h-8"
            textClassName="text-xs"
          />
          <span
            className={`absolute -bottom-0.5 -right-0.5 w-2.5 h-2.5 rounded-full border-2 border-white ${
              user ? 'bg-green-500' : 'bg-slate-400'
            }`}
          />
        </div>
        <ChevronDown
          size={14}
          className={`text-slate-500 transition-transform duration-150 hidden sm:block ${
            isOpen ? 'rotate-180' : ''
          }`}
        />
      </button>

      <AnimatePresence>
        {isOpen && (
          <motion.div
            initial={{ opacity: 0, y: 8, scale: 0.96 }}
            animate={{ opacity: 1, y: 0, scale: 1 }}
            exit={{ opacity: 0, y: 6, scale: 0.96 }}
            transition={{ duration: 0.15 }}
            className="absolute right-0 top-full mt-2 w-72 sm:w-80 bg-white rounded-2xl shadow-2xl border border-slate-200 overflow-hidden z-[90]"
          >
            {/* Profile Header & Photo Editor */}
            <div className="p-4 bg-gradient-to-b from-sky-50/70 to-white border-b border-slate-100">
              <div className="flex items-center gap-3.5">
                <button
                  type="button"
                  disabled={isProcessingPhoto}
                  onClick={() => fileInputRef.current?.click()}
                  className="relative group rounded-full cursor-pointer focus:outline-none focus:ring-2 focus:ring-blue-500 focus:ring-offset-2 shrink-0"
                  title="Change profile photo"
                  aria-label="Change profile photo"
                >
                  <UserAvatar
                    src={avatarSrc}
                    name={user?.name}
                    username={user?.username}
                    className="w-16 h-16"
                    textClassName="text-lg"
                  />
                  <span className="absolute inset-0 rounded-full bg-slate-900/45 opacity-0 group-hover:opacity-100 transition-opacity flex items-center justify-center text-white">
                    <Camera size={18} />
                  </span>
                  <span className="absolute bottom-0 right-0 w-6 h-6 rounded-full bg-blue-600 text-white border-2 border-white flex items-center justify-center shadow-sm">
                    <Camera size={12} />
                  </span>
                </button>

                <div className="min-w-0 flex-1">
                  {user ? (
                    <>
                      <p className="text-sm font-bold text-slate-900 truncate">{user.name}</p>
                      <p className="text-xs font-medium text-blue-600 truncate">@{user.username}</p>
                      {user.email && (
                        <p className="text-[11px] text-slate-500 truncate mt-0.5">{user.email}</p>
                      )}
                      <span className="inline-flex items-center gap-1 mt-1.5 px-2 py-0.5 rounded-full bg-green-50 text-green-700 border border-green-200 text-[10px] font-semibold">
                        <UserCheck size={10} />
                        Signed in
                      </span>
                    </>
                  ) : (
                    <>
                      <p className="text-sm font-bold text-slate-900">Guest</p>
                      <p className="text-xs text-slate-500 mt-0.5">Sign in with your Next account</p>
                    </>
                  )}
                </div>
              </div>

              {photoError && (
                <p className="mt-2.5 text-[11px] text-red-600 bg-red-50 border border-red-200 rounded-lg px-2.5 py-1.5">
                  {photoError}
                </p>
              )}

              {/* Photo Action Controls */}
              <div className="mt-3.5 flex items-center gap-2">
                <button
                  type="button"
                  disabled={isProcessingPhoto}
                  onClick={() => fileInputRef.current?.click()}
                  className="flex-1 py-1.5 px-2.5 text-xs font-medium text-slate-700 bg-white hover:bg-slate-50 border border-slate-200 rounded-lg transition-colors flex items-center justify-center gap-1.5 cursor-pointer disabled:opacity-60"
                >
                  <Upload size={13} />
                  <span>{isProcessingPhoto ? 'Updating...' : 'Change Photo'}</span>
                </button>
                {avatarSrc && (
                  <button
                    type="button"
                    onClick={() => {
                      setPhotoError(null);
                      onAvatarChange(null);
                    }}
                    className="py-1.5 px-2.5 text-xs font-medium text-slate-500 hover:text-red-600 bg-white hover:bg-red-50 border border-slate-200 hover:border-red-200 rounded-lg transition-colors flex items-center gap-1 cursor-pointer"
                    title="Reset to default initials"
                  >
                    <Trash2 size={13} />
                    <span>Reset</span>
                  </button>
                )}
              </div>

              {/* Quick Avatar Presets */}
              <div className="mt-2.5 flex items-center justify-between gap-2 pt-2 border-t border-slate-100">
                <span className="text-[11px] text-slate-400 font-medium">Quick styles</span>
                <div className="flex items-center gap-1.5">
                  {PRESET_AVATARS.map((preset) => (
                    <button
                      key={preset.id}
                      type="button"
                      onClick={() => handleSelectPreset(preset.bg, preset.symbol)}
                      title={`Use ${preset.label} style`}
                      className="w-6 h-6 rounded-full text-[11px] font-bold text-white shadow-sm hover:scale-110 transition-transform cursor-pointer flex items-center justify-center border border-white"
                      style={{
                        background: `linear-gradient(135deg, ${preset.bg[0]}, ${preset.bg[1]})`,
                      }}
                    >
                      {preset.symbol}
                    </button>
                  ))}
                </div>
              </div>
            </div>

            {/* Auth Actions */}
            <div className="p-2.5 space-y-1 bg-white">
              {user ? (
                <>
                  <button
                    type="button"
                    onClick={() => {
                      setIsOpen(false);
                      onOpenLogin();
                    }}
                    className="w-full py-2 px-3 text-xs font-semibold text-slate-700 hover:text-blue-700 hover:bg-blue-50 rounded-xl transition-colors flex items-center gap-2 cursor-pointer"
                  >
                    <RefreshCw size={14} />
                    <span>Switch Next Account</span>
                  </button>
                  <button
                    type="button"
                    onClick={async () => {
                      setIsOpen(false);
                      await onLogout();
                    }}
                    className="w-full py-2 px-3 text-xs font-semibold text-red-600 hover:bg-red-50 rounded-xl transition-colors flex items-center gap-2 cursor-pointer"
                  >
                    <LogOut size={14} />
                    <span>Log out</span>
                  </button>
                </>
              ) : (
                <button
                  type="button"
                  onClick={() => {
                    setIsOpen(false);
                    onOpenLogin();
                  }}
                  className="w-full py-2.5 px-3 text-xs font-semibold text-white bg-blue-600 hover:bg-blue-700 rounded-xl transition-colors flex items-center justify-center gap-2 cursor-pointer shadow-sm"
                >
                  <LogIn size={14} />
                  <span>Log in with Next</span>
                </button>
              )}
            </div>
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  );
}
