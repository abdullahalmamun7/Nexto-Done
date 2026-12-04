import React, { useState } from 'react';
import { motion, AnimatePresence } from 'motion/react';
import {
  Settings,
  X,
  Sun,
  RotateCcw,
  Plus,
  Trash2,
  Play,
  ArrowLeft,
  Save,
} from 'lucide-react';
import type { BounceStyle, EyeExpression, Message, RobotEmote } from '../types';
import {
  DEFAULT_ROBOT_BRIGHTNESS,
  EMOTE_EMOJI_OPTIONS,
  MAX_ROBOT_BRIGHTNESS,
  MIN_ROBOT_BRIGHTNESS,
} from '../constants';
import NextoRobot3D from './NextoRobot3D';
import NextoLogo from './NextoLogo';

interface SettingsModalProps {
  isOpen: boolean;
  onClose: () => void;
  appVolume: number;
  onAppVolumeChange: (val: number) => void;
  selectedVoice: string;
  onSelectedVoiceChange: (val: string) => void;
  robotBrightness: number;
  onRobotBrightnessChange: (val: number) => void;
  allEmotes: RobotEmote[];
  onAddCustomEmote: (emote: RobotEmote) => void;
  onDeleteCustomEmote: (id: string) => void;
  onPlayEmote: (emote: RobotEmote) => void;
  messages: Message[];
}

const createDefaultDraftEmote = (): Omit<RobotEmote, 'id'> => ({
  name: 'My Emote',
  icon: '✨',
  isCustom: true,
  duration: 2.5,
  headTiltZ: 0.15,
  headTiltX: -0.05,
  headTurnY: 0.15,
  leftArmRaise: 0.4,
  leftArmWave: false,
  rightArmRaise: 1.4,
  rightArmWave: true,
  bounceStyle: 'gentle',
  antennaWiggle: 0.6,
  eyeExpression: 'happy',
  cheekGlow: 0.6,
  speed: 1.1,
});

const SettingsModal: React.FC<SettingsModalProps> = ({
  isOpen,
  onClose,
  appVolume,
  onAppVolumeChange,
  selectedVoice,
  onSelectedVoiceChange,
  robotBrightness,
  onRobotBrightnessChange,
  allEmotes,
  onAddCustomEmote,
  onDeleteCustomEmote,
  onPlayEmote,
  messages,
}) => {
  const [isCreatingEmote, setIsCreatingEmote] = useState(false);
  const [draft, setDraft] = useState<Omit<RobotEmote, 'id'>>(createDefaultDraftEmote);

  const handleSaveCustomEmote = (e: React.FormEvent) => {
    e.preventDefault();
    const trimmedName = draft.name.trim() || 'Custom Emote';
    const newEmote: RobotEmote = {
      ...draft,
      name: trimmedName,
      id: `custom-${Date.now()}`,
      isCustom: true,
    };
    onAddCustomEmote(newEmote);
    onPlayEmote(newEmote);
    setDraft(createDefaultDraftEmote());
    setIsCreatingEmote(false);
  };

  const previewEmote: RobotEmote = {
    ...draft,
    id: 'draft-preview',
  };

  return (
    <AnimatePresence>
      {isOpen && (
        <div className="fixed inset-0 flex items-center justify-center z-[100] p-4">
          <motion.div
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            onClick={onClose}
            className="absolute inset-0 bg-black/45"
          />
          <motion.div
            initial={{ scale: 0.92, opacity: 0 }}
            animate={{ scale: 1, opacity: 1 }}
            exit={{ scale: 0.92, opacity: 0 }}
            className="relative bg-white rounded-2xl shadow-2xl w-full max-w-md max-h-[90vh] flex flex-col overflow-hidden"
          >
            {/* Header */}
            <div className="flex justify-between items-center px-6 py-4 border-b border-gray-100 shrink-0">
              <div className="flex items-center gap-2">
                {isCreatingEmote && (
                  <button
                    onClick={() => setIsCreatingEmote(false)}
                    className="p-1.5 -ml-1.5 hover:bg-gray-100 rounded-full text-gray-600"
                    title="Back to Controls"
                  >
                    <ArrowLeft size={18} />
                  </button>
                )}
                <h2 className="text-lg font-bold flex items-center gap-2 text-gray-800">
                  {isCreatingEmote ? (
                    <>
                      <NextoLogo className="w-5 h-5" brightness={robotBrightness} /> Create Custom Emote
                    </>
                  ) : (
                    <>
                      <Settings size={20} className="text-blue-600" /> Controls
                    </>
                  )}
                </h2>
              </div>
              <button
                onClick={onClose}
                className="p-1.5 hover:bg-gray-100 rounded-full text-gray-500"
                aria-label="Close settings"
              >
                <X size={20} />
              </button>
            </div>

            {/* Body */}
            <div className="overflow-y-auto p-6 space-y-6">
              {isCreatingEmote ? (
                <form onSubmit={handleSaveCustomEmote} className="space-y-4">
                  {/* Live 3D Emote Preview */}
                  <div className="h-48 w-full rounded-2xl bg-gradient-to-b from-sky-50 to-blue-50 border border-blue-100 overflow-hidden">
                    <NextoRobot3D
                      state="idle"
                      brightness={robotBrightness}
                      activeEmote={previewEmote}
                      loopEmote={true}
                      enableOrbit={true}
                      cameraDistance={4.3}
                      cameraY={1.52}
                      targetY={1.32}
                    />
                  </div>

                  {/* Name & Icon */}
                  <div className="grid grid-cols-1 gap-3">
                    <div>
                      <label className="block text-xs font-semibold text-gray-600 mb-1">
                        Emote Name
                      </label>
                      <input
                        type="text"
                        maxLength={24}
                        value={draft.name}
                        onChange={(e) => setDraft((d) => ({ ...d, name: e.target.value }))}
                        placeholder="e.g. Salam, Power Cheer..."
                        className="w-full px-3 py-2 text-sm border border-gray-200 rounded-lg focus:ring-2 focus:ring-blue-500 outline-none"
                      />
                    </div>
                    <div>
                      <label className="block text-xs font-semibold text-gray-600 mb-1">
                        Icon
                      </label>
                      <div className="flex flex-wrap gap-1.5">
                        {EMOTE_EMOJI_OPTIONS.map((emoji) => (
                          <button
                            key={emoji}
                            type="button"
                            onClick={() => setDraft((d) => ({ ...d, icon: emoji }))}
                            className={`w-8 h-8 rounded-lg text-base flex items-center justify-center border transition-all ${
                              draft.icon === emoji
                                ? 'bg-blue-600 border-blue-600 shadow-sm scale-105'
                                : 'bg-gray-50 border-gray-200 hover:bg-blue-50'
                            }`}
                          >
                            {emoji}
                          </button>
                        ))}
                      </div>
                    </div>
                  </div>

                  {/* Arm & Head Controls */}
                  <div className="space-y-3 bg-gray-50 p-3.5 rounded-xl border border-gray-100">
                    <div>
                      <div className="flex justify-between text-xs font-medium text-gray-700 mb-1">
                        <span>Left Arm Raise</span>
                        <span>{Math.round((draft.leftArmRaise / 1.8) * 100)}%</span>
                      </div>
                      <div className="flex items-center gap-3">
                        <input
                          type="range"
                          min="0"
                          max="1.8"
                          step="0.05"
                          value={draft.leftArmRaise}
                          onChange={(e) =>
                            setDraft((d) => ({ ...d, leftArmRaise: parseFloat(e.target.value) }))
                          }
                          className="flex-1 h-1.5 bg-gray-200 rounded-lg accent-blue-600"
                        />
                        <label className="flex items-center gap-1 text-xs text-gray-600 cursor-pointer">
                          <input
                            type="checkbox"
                            checked={draft.leftArmWave}
                            onChange={(e) =>
                              setDraft((d) => ({ ...d, leftArmWave: e.target.checked }))
                            }
                            className="accent-blue-600"
                          />
                          Wave
                        </label>
                      </div>
                    </div>

                    <div>
                      <div className="flex justify-between text-xs font-medium text-gray-700 mb-1">
                        <span>Right Arm Raise</span>
                        <span>{Math.round((draft.rightArmRaise / 1.8) * 100)}%</span>
                      </div>
                      <div className="flex items-center gap-3">
                        <input
                          type="range"
                          min="0"
                          max="1.8"
                          step="0.05"
                          value={draft.rightArmRaise}
                          onChange={(e) =>
                            setDraft((d) => ({ ...d, rightArmRaise: parseFloat(e.target.value) }))
                          }
                          className="flex-1 h-1.5 bg-gray-200 rounded-lg accent-blue-600"
                        />
                        <label className="flex items-center gap-1 text-xs text-gray-600 cursor-pointer">
                          <input
                            type="checkbox"
                            checked={draft.rightArmWave}
                            onChange={(e) =>
                              setDraft((d) => ({ ...d, rightArmWave: e.target.checked }))
                            }
                            className="accent-blue-600"
                          />
                          Wave
                        </label>
                      </div>
                    </div>

                    <div className="grid grid-cols-2 gap-3">
                      <div>
                        <label className="block text-xs font-medium text-gray-700 mb-1">
                          Head Tilt ({draft.headTiltZ.toFixed(2)})
                        </label>
                        <input
                          type="range"
                          min="-0.45"
                          max="0.45"
                          step="0.05"
                          value={draft.headTiltZ}
                          onChange={(e) =>
                            setDraft((d) => ({ ...d, headTiltZ: parseFloat(e.target.value) }))
                          }
                          className="w-full h-1.5 bg-gray-200 rounded-lg accent-blue-600"
                        />
                      </div>
                      <div>
                        <label className="block text-xs font-medium text-gray-700 mb-1">
                          Head Nod ({draft.headTiltX.toFixed(2)})
                        </label>
                        <input
                          type="range"
                          min="-0.35"
                          max="0.35"
                          step="0.05"
                          value={draft.headTiltX}
                          onChange={(e) =>
                            setDraft((d) => ({ ...d, headTiltX: parseFloat(e.target.value) }))
                          }
                          className="w-full h-1.5 bg-gray-200 rounded-lg accent-blue-600"
                        />
                      </div>
                    </div>

                    <div className="grid grid-cols-2 gap-3">
                      <div>
                        <label className="block text-xs font-medium text-gray-700 mb-1">
                          Eye Expression
                        </label>
                        <select
                          value={draft.eyeExpression}
                          onChange={(e) =>
                            setDraft((d) => ({
                              ...d,
                              eyeExpression: e.target.value as EyeExpression,
                            }))
                          }
                          className="w-full p-1.5 text-xs border rounded-lg bg-white"
                        >
                          <option value="normal">Normal</option>
                          <option value="happy">Happy</option>
                          <option value="wink">Wink</option>
                          <option value="wide">Wide / Excited</option>
                        </select>
                      </div>
                      <div>
                        <label className="block text-xs font-medium text-gray-700 mb-1">
                          Bounce / Motion
                        </label>
                        <select
                          value={draft.bounceStyle}
                          onChange={(e) =>
                            setDraft((d) => ({
                              ...d,
                              bounceStyle: e.target.value as BounceStyle,
                            }))
                          }
                          className="w-full p-1.5 text-xs border rounded-lg bg-white"
                        >
                          <option value="none">Still</option>
                          <option value="gentle">Gentle Float</option>
                          <option value="energetic">Energetic Dance</option>
                          <option value="spin">360° Spin</option>
                        </select>
                      </div>
                    </div>

                    <div className="grid grid-cols-2 gap-3">
                      <div>
                        <label className="block text-xs font-medium text-gray-700 mb-1">
                          Cheek Glow ({Math.round(draft.cheekGlow * 100)}%)
                        </label>
                        <input
                          type="range"
                          min="0"
                          max="1"
                          step="0.1"
                          value={draft.cheekGlow}
                          onChange={(e) =>
                            setDraft((d) => ({ ...d, cheekGlow: parseFloat(e.target.value) }))
                          }
                          className="w-full h-1.5 bg-gray-200 rounded-lg accent-blue-600"
                        />
                      </div>
                      <div>
                        <label className="block text-xs font-medium text-gray-700 mb-1">
                          Speed ({draft.speed.toFixed(1)}x)
                        </label>
                        <input
                          type="range"
                          min="0.6"
                          max="2.0"
                          step="0.1"
                          value={draft.speed}
                          onChange={(e) =>
                            setDraft((d) => ({ ...d, speed: parseFloat(e.target.value) }))
                          }
                          className="w-full h-1.5 bg-gray-200 rounded-lg accent-blue-600"
                        />
                      </div>
                    </div>
                  </div>

                  <button
                    type="submit"
                    className="w-full py-2.5 bg-blue-600 hover:bg-blue-700 text-white rounded-xl font-semibold text-sm flex items-center justify-center gap-2 transition-colors shadow-sm"
                  >
                    <Save size={16} />
                    <span>Save Emote</span>
                  </button>
                </form>
              ) : (
                <>
                  {/* Robot Brightness */}
                  <div className="space-y-2.5 bg-sky-50/70 p-3.5 rounded-xl border border-sky-100">
                    <div className="flex justify-between items-center">
                      <label className="text-sm font-semibold text-gray-800 flex items-center gap-1.5">
                        <Sun size={16} className="text-amber-500" /> Robot Brightness
                      </label>
                      <div className="flex items-center gap-2">
                        <span className="text-xs font-bold text-blue-700 bg-blue-100 px-2 py-0.5 rounded-md">
                          {robotBrightness}%
                        </span>
                        {robotBrightness !== DEFAULT_ROBOT_BRIGHTNESS && (
                          <button
                            type="button"
                            onClick={() => onRobotBrightnessChange(DEFAULT_ROBOT_BRIGHTNESS)}
                            className="text-xs text-gray-500 hover:text-blue-600 p-1 rounded"
                            title={`Reset to default (${DEFAULT_ROBOT_BRIGHTNESS}%)`}
                          >
                            <RotateCcw size={13} />
                          </button>
                        )}
                      </div>
                    </div>
                    <input
                      type="range"
                      min={MIN_ROBOT_BRIGHTNESS}
                      max={MAX_ROBOT_BRIGHTNESS}
                      step={5}
                      value={robotBrightness}
                      onChange={(e) => onRobotBrightnessChange(parseInt(e.target.value, 10))}
                      className="w-full h-2 bg-gray-200 rounded-lg appearance-none cursor-pointer accent-blue-600"
                    />
                    <div className="flex justify-between text-[11px] text-gray-400">
                      <span>Dim ({MIN_ROBOT_BRIGHTNESS}%)</span>
                      <span>Default ({DEFAULT_ROBOT_BRIGHTNESS}%)</span>
                      <span>Max ({MAX_ROBOT_BRIGHTNESS}%)</span>
                    </div>
                  </div>

                  {/* Emotes Section */}
                  <div className="space-y-3">
                    <div className="flex items-center justify-between">
                      <label className="text-sm font-semibold text-gray-800 flex items-center gap-1.5">
                        <NextoLogo className="w-5 h-5" brightness={robotBrightness} /> Robot Emotes
                      </label>
                      <button
                        type="button"
                        onClick={() => setIsCreatingEmote(true)}
                        className="px-3 py-1.5 bg-blue-600 hover:bg-blue-700 text-white rounded-lg text-xs font-semibold flex items-center gap-1 transition-colors shadow-sm"
                      >
                        <Plus size={14} /> Add Emote
                      </button>
                    </div>

                    <div className="grid grid-cols-2 gap-2 max-h-40 overflow-y-auto pr-0.5">
                      {allEmotes.map((emote) => (
                        <div
                          key={emote.id}
                          className="flex items-center justify-between px-2.5 py-2 bg-gray-50 hover:bg-blue-50/70 border border-gray-200 rounded-xl transition-colors"
                        >
                          <button
                            type="button"
                            onClick={() => onPlayEmote(emote)}
                            className="flex items-center gap-1.5 text-left min-w-0 flex-1"
                            title={`Play ${emote.name}`}
                          >
                            <span className="text-base shrink-0">{emote.icon}</span>
                            <span className="text-xs font-medium text-gray-700 truncate">
                              {emote.name}
                            </span>
                          </button>
                          <div className="flex items-center gap-1 shrink-0 ml-1">
                            <button
                              type="button"
                              onClick={() => onPlayEmote(emote)}
                              className="p-1 text-blue-600 hover:bg-blue-100 rounded"
                              title="Play Emote"
                            >
                              <Play size={12} />
                            </button>
                            {emote.isCustom && (
                              <button
                                type="button"
                                onClick={() => onDeleteCustomEmote(emote.id)}
                                className="p-1 text-red-500 hover:bg-red-100 rounded"
                                title="Delete Custom Emote"
                              >
                                <Trash2 size={12} />
                              </button>
                            )}
                          </div>
                        </div>
                      ))}
                    </div>
                  </div>

                  {/* Voice Volume */}
                  <div className="space-y-2">
                    <label className="text-sm font-medium text-gray-700 flex justify-between">
                      Voice Volume <span>{appVolume}%</span>
                    </label>
                    <input
                      type="range"
                      min="0"
                      max="100"
                      value={appVolume}
                      onChange={(e) => onAppVolumeChange(parseInt(e.target.value, 10))}
                      className="w-full h-2 bg-gray-200 rounded-lg appearance-none cursor-pointer accent-blue-600"
                    />
                  </div>

                  {/* Voice Selection */}
                  <div className="space-y-2">
                    <label className="text-sm font-medium text-gray-700">Voice Selection</label>
                    <select
                      value={selectedVoice}
                      onChange={(e) => onSelectedVoiceChange(e.target.value)}
                      className="w-full p-2 border rounded-lg bg-white focus:ring-2 focus:ring-blue-500 outline-none text-sm"
                    >
                      <option value="Zephyr">Zephyr (Default)</option>
                      <option value="Puck">Puck (Soft)</option>
                      <option value="Charon">Charon (Deep)</option>
                      <option value="Kore">Kore (Clear)</option>
                      <option value="Fenrir">Fenrir (Strong)</option>
                    </select>
                  </div>

                  {/* Save History */}
                  <div className="pt-4 border-t">
                    <button
                      onClick={() => {
                        const data = JSON.stringify(messages, null, 2);
                        const blob = new Blob([data], { type: 'application/json' });
                        const url = URL.createObjectURL(blob);
                        const a = document.createElement('a');
                        a.href = url;
                        a.download = `nexto-history-${new Date().toISOString().split('T')[0]}.json`;
                        a.click();
                        URL.revokeObjectURL(url);
                      }}
                      className="w-full py-2 bg-gray-100 text-gray-800 hover:bg-gray-200 rounded-lg flex items-center justify-center gap-2 transition-colors font-medium text-sm"
                    >
                      Save History to File
                    </button>
                  </div>
                </>
              )}
            </div>
          </motion.div>
        </div>
      )}
    </AnimatePresence>
  );
};

export default SettingsModal;
