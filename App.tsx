
import React, { useState, useRef, useEffect, useCallback } from 'react';
import { Mic, History, Settings, Trash2, X, Bot, RefreshCw, Maximize2, Minimize2 } from 'lucide-react';
import { motion, AnimatePresence } from 'motion/react';
import type { Message, RobotEmote } from './types';
import ChatMessage from './components/ChatMessage';
import ChatInput from './components/ChatInput';
import NextoRobot3D from './components/NextoRobot3D';
import NextoLogo from './components/NextoLogo';
import VoiceAssistant from './components/VoiceAssistant';
import SettingsModal from './components/SettingsModal';
import NextoCodeIDE from './components/nexto-code/NextoCodeIDE';
import NextLoginModal, { type NextAccountUser } from './components/NextLoginModal';
import ProfileMenu from './components/ProfileMenu';
import ErrorBoundary from './components/ErrorBoundary';
import VercelIntegrationLanding from './components/VercelIntegrationLanding';
import { isSafeAvatarUrl } from './components/UserAvatar';
import { BUILTIN_EMOTES, DEFAULT_ROBOT_BRIGHTNESS } from './constants';
import {
  isAllowedOriginStrictly,
  isAuthorizedRuntimeHost,
  sanitizeStoredMessages,
  setClientSeal,
  withClientSealHeaders,
} from './utils/clientSecurity';

const ACCEPTED_PARENT_TOKEN_TYPES = new Set([
  'NEXT_SSO_TOKEN',
  'NEXTO_AUTH_TOKEN',
  'NEXT_AUTH_TOKEN',
  'NEXTO_SSO_TOKEN',
  'NEXT_SSO_SUCCESS',
  'SSO_TOKEN',
  'AUTH_TOKEN',
]);

const PARENT_PING_TYPES = new Set([
  'NEXTO_AUTH_PING',
  'NEXT_AUTH_PING',
  'NEXTO_CHECK_AUTH',
  'CHECK_AUTH',
  'NEXTO_PING',
  'PING',
]);

interface EarlySsoMessage {
  data: unknown;
  origin: string;
  source: MessageEventSource | null;
}

declare global {
  interface Window {
    __nextoEarlySsoMessages?: EarlySsoMessage[];
    __nextoEarlySsoHandler?: (event: MessageEvent) => void;
  }
}

function isInsideIframe(): boolean {
  try {
    return window.self !== window.top;
  } catch {
    return true;
  }
}

function isAllowedParentOrigin(origin: string, extraOrigin?: string | null): boolean {
  return isAllowedOriginStrictly(origin, extraOrigin);
}

function getParentTargetOrigin(
  observedParentOrigin?: string | null,
  extraOrigin?: string | null,
): string {
  if (
    observedParentOrigin &&
    observedParentOrigin !== window.location.origin &&
    isAllowedParentOrigin(observedParentOrigin, extraOrigin)
  ) {
    return observedParentOrigin;
  }
  if (extraOrigin && isAllowedParentOrigin(extraOrigin, extraOrigin)) {
    try {
      return new URL(extraOrigin).origin;
    } catch {
      // ignore invalid extraOrigin
    }
  }
  try {
    if (document.referrer) {
      const refOrigin = new URL(document.referrer).origin;
      if (refOrigin !== window.location.origin && isAllowedParentOrigin(refOrigin, extraOrigin)) {
        return refOrigin;
      }
    }
  } catch {
    // ignore referrer errors
  }
  return 'https://next-nexto.vercel.app';
}

function parseParentSsoPayload(rawData: unknown): { type: string; token: string } {
  let obj: Record<string, unknown> | null = null;
  if (typeof rawData === 'string') {
    const trimmed = rawData.trim();
    if (trimmed.split('.').length === 3 && !trimmed.startsWith('{')) {
      return { type: 'NEXT_SSO_TOKEN', token: trimmed };
    }
    if (trimmed.startsWith('{')) {
      try {
        const parsed = JSON.parse(trimmed);
        if (parsed && typeof parsed === 'object') {
          obj = parsed as Record<string, unknown>;
        }
      } catch {
        return { type: '', token: '' };
      }
    }
  } else if (rawData && typeof rawData === 'object') {
    obj = rawData as Record<string, unknown>;
  }

  if (!obj) return { type: '', token: '' };

  const rawType = typeof obj.type === 'string' ? obj.type : '';
  const nested =
    obj.data && typeof obj.data === 'object' ? (obj.data as Record<string, unknown>) : null;
  const candidate =
    obj.token ??
    obj.ssoToken ??
    obj.jwt ??
    obj.accessToken ??
    obj.access_token ??
    obj.idToken ??
    obj.id_token ??
    nested?.token ??
    nested?.ssoToken ??
    nested?.jwt;

  const rawToken = typeof candidate === 'string' ? candidate.trim() : '';
  return { type: rawType, token: rawToken };
}

const App: React.FC = () => {
  const [messages, setMessages] = useState<Message[]>([]);
  const [isLoading, setIsLoading] = useState<boolean>(false);
  const [error, setError] = useState<string | null>(null);
  const [isVoiceOpen, setIsVoiceOpen] = useState(false);
  const [voiceVolume, setVoiceVolume] = useState(0);
  const [isHistoryOpen, setIsHistoryOpen] = useState(false);
  const [isSettingsOpen, setIsSettingsOpen] = useState(false);
  const [isSylhetyAIOpen, setIsSylhetyAIOpen] = useState(false);
  const [isSylhetyAIFullscreen, setIsSylhetyAIFullscreen] = useState(false);
  const [isCodeOpen, setIsCodeOpen] = useState(false);
  const [vercelLandingRoute, setVercelLandingRoute] = useState<'configure' | 'import' | null>(() => {
    try {
      const path = window.location.pathname.replace(/\/+$/, '');
      if (path === '/vercel/configure') return 'configure';
      if (path === '/vercel/import') return 'import';
    } catch {
      // ignore location errors
    }
    return null;
  });
  const [appVolume, setAppVolume] = useState(100);
  const [selectedVoice, setSelectedVoice] = useState('Zephyr');
  const [robotBrightness, setRobotBrightness] = useState<number>(() => {
    try {
      const saved = localStorage.getItem('nexto_robot_brightness_v2');
      if (saved) {
        const parsed = Number(saved);
        if (!Number.isNaN(parsed) && parsed >= 40 && parsed <= 160) return parsed;
      }
    } catch {
      // ignore storage errors
    }
    return DEFAULT_ROBOT_BRIGHTNESS;
  });
  const [customEmotes, setCustomEmotes] = useState<RobotEmote[]>(() => {
    try {
      const saved = localStorage.getItem('nexto_custom_emotes');
      if (saved) {
        const parsed = JSON.parse(saved);
        if (Array.isArray(parsed)) {
          return parsed
            .filter(
              (item): item is RobotEmote =>
                Boolean(item) &&
                typeof item === 'object' &&
                typeof item.id === 'string' &&
                typeof item.name === 'string',
            )
            .slice(0, 30);
        }
      }
    } catch {
      // ignore storage errors
    }
    return [];
  });
  const [isAuthorizedHost] = useState<boolean>(() => isAuthorizedRuntimeHost());
  const [activeEmote, setActiveEmote] = useState<RobotEmote | null>(null);
  const [emoteTriggerId, setEmoteTriggerId] = useState(0);
  const [user, setUser] = useState<NextAccountUser | null>(null);
  const [isCheckingAuth, setIsCheckingAuth] = useState(true);
  const [isLoginModalOpen, setIsLoginModalOpen] = useState(false);
  const [ssoBridgeError, setSsoBridgeError] = useState<string | null>(null);
  const [customAvatar, setCustomAvatar] = useState<string | null>(null);

  const chatContainerRef = useRef<HTMLDivElement>(null);
  const lastInputEmoteRef = useRef<number>(0);
  const ssoTokenInFlightRef = useRef<boolean>(false);
  const authenticatedRef = useRef<boolean>(false);
  const ssoOriginRef = useRef<string | null>(null);
  const observedParentOriginRef = useRef<string | null>(null);
  const memorySessionTokenRef = useRef<string | null>(null);

  const avatarStorageKey = `nexto_profile_avatar_${user?.uid || 'guest'}`;

  useEffect(() => {
    try {
      const saved = localStorage.getItem(avatarStorageKey);
      if (saved && isSafeAvatarUrl(saved)) {
        setCustomAvatar(saved);
      } else {
        setCustomAvatar(null);
      }
    } catch {
      setCustomAvatar(null);
    }
  }, [avatarStorageKey]);

  const handleAvatarChange = useCallback(
    (newAvatar: string | null) => {
      setCustomAvatar(newAvatar);
      try {
        if (newAvatar && isSafeAvatarUrl(newAvatar)) {
          localStorage.setItem(avatarStorageKey, newAvatar);
        } else {
          localStorage.removeItem(avatarStorageKey);
        }
      } catch {
        // ignore storage errors
      }
    },
    [avatarStorageKey],
  );

  const effectiveAvatar = customAvatar || (user?.avatar && isSafeAvatarUrl(user.avatar) ? user.avatar : null);

  useEffect(() => {
    let active = true;

    const postReadyToParent = (authenticated: boolean, currentUser?: NextAccountUser | null) => {
      if (!isInsideIframe() || !window.parent) return;
      try {
        window.parent.postMessage(
          authenticated && currentUser
            ? { type: 'NEXTO_AUTH_READY', authenticated: true, user: currentUser }
            : { type: 'NEXTO_AUTH_READY', authenticated: false },
          getParentTargetOrigin(observedParentOriginRef.current, ssoOriginRef.current),
        );
      } catch {
        // ignore postMessage errors
      }
    };

    const exchangeSsoToken = async (rawToken: string, replyOrigin?: string) => {
      if (!rawToken || ssoTokenInFlightRef.current) return;
      ssoTokenInFlightRef.current = true;
      setSsoBridgeError(null);

      try {
        const res = await fetch('/api/auth/next/session', {
          method: 'POST',
          headers: withClientSealHeaders({ 'Content-Type': 'application/json' }),
          credentials: 'include',
          body: JSON.stringify({ token: rawToken }),
        });
        const data = (await res.json().catch(() => ({}))) as {
          user?: NextAccountUser;
          sessionToken?: string;
          clientSeal?: string;
          ssoOrigin?: string;
          error?: string;
        };

        if (data.ssoOrigin) {
          ssoOriginRef.current = data.ssoOrigin;
        }
        if (data.clientSeal) {
          setClientSeal(data.clientSeal);
        }

        if (!res.ok || !data.user) {
          throw new Error(data.error || 'Could not verify Next sign-in token.');
        }

        if (!active) return;
        authenticatedRef.current = true;
        if (data.sessionToken) {
          memorySessionTokenRef.current = data.sessionToken;
        }
        try {
          sessionStorage.removeItem('nexto_skip_auto_sso');
        } catch {
          // ignore storage errors
        }

        setUser(data.user);
        setIsLoginModalOpen(false);
        setIsCheckingAuth(false);

        try {
          if (isInsideIframe() && window.parent) {
            const targetOrigin =
              replyOrigin &&
              replyOrigin !== window.location.origin &&
              isAllowedParentOrigin(replyOrigin, ssoOriginRef.current)
                ? replyOrigin
                : getParentTargetOrigin(observedParentOriginRef.current, ssoOriginRef.current);

            window.parent.postMessage(
              { type: 'NEXTO_AUTH_SUCCESS', authenticated: true, user: data.user },
              targetOrigin,
            );
          }
        } catch {
          // ignore cross-origin postMessage errors
        }
      } catch (err) {
        if (!active) return;
        setSsoBridgeError(err instanceof Error ? err.message : 'Sign-in failed. Please try again.');
        setIsLoginModalOpen(true);
        setIsCheckingAuth(false);
      } finally {
        ssoTokenInFlightRef.current = false;
      }
    };

    const processIncomingMessage = (
      rawData: unknown,
      origin: string,
      source: MessageEventSource | null,
    ) => {
      if (!origin || !isAllowedParentOrigin(origin, ssoOriginRef.current)) return;
      if (isInsideIframe() && source && source !== window.parent && source !== window.top) return;

      if (origin !== window.location.origin) {
        observedParentOriginRef.current = origin;
      }

      const { type: rawType, token: rawToken } = parseParentSsoPayload(rawData);

      if (PARENT_PING_TYPES.has(rawType)) {
        postReadyToParent(authenticatedRef.current);
        return;
      }

      const looksLikeJwt = rawToken.split('.').length === 3;
      if (!rawToken || (!ACCEPTED_PARENT_TOKEN_TYPES.has(rawType) && !looksLikeJwt)) {
        return;
      }

      void exchangeSsoToken(rawToken, origin);
    };

    const handleParentMessage = (event: MessageEvent) => {
      processIncomingMessage(event.data, event.origin, event.source);
    };

    window.addEventListener('message', handleParentMessage);

    // Unhook and drain any messages buffered before React mounted (e.g. iframe onLoad)
    if (window.__nextoEarlySsoHandler) {
      window.removeEventListener('message', window.__nextoEarlySsoHandler);
      delete window.__nextoEarlySsoHandler;
    }
    const buffered = window.__nextoEarlySsoMessages;
    if (Array.isArray(buffered) && buffered.length > 0) {
      window.__nextoEarlySsoMessages = [];
      for (const item of buffered) {
        processIncomingMessage(item.data, item.origin, item.source);
      }
    }

    // Check URL search/hash for direct SSO token handoff (?token=... or ?sso_token=...)
    let urlToken = '';
    let hasAuthError = false;
    let hasAutoSsoParam = false;
    try {
      const searchParams = new URLSearchParams(window.location.search);
      const hashParams = new URLSearchParams(
        window.location.hash.startsWith('#') ? window.location.hash.slice(1) : '',
      );
      hasAuthError = searchParams.has('auth_error');
      hasAutoSsoParam =
        searchParams.get('auto_sso') === '1' ||
        searchParams.get('sso') === '1' ||
        searchParams.get('from') === 'next';

      urlToken = (
        searchParams.get('token') ||
        searchParams.get('sso_token') ||
        searchParams.get('jwt') ||
        hashParams.get('token') ||
        hashParams.get('sso_token') ||
        ''
      ).trim();

      if (urlToken) {
        searchParams.delete('token');
        searchParams.delete('sso_token');
        searchParams.delete('jwt');
        hashParams.delete('token');
        hashParams.delete('sso_token');
        const nextSearch = searchParams.toString() ? `?${searchParams.toString()}` : '';
        const nextHash = hashParams.toString() ? `#${hashParams.toString()}` : '';
        window.history.replaceState({}, '', `${window.location.pathname}${nextSearch}${nextHash}`);
      }
    } catch {
      // ignore URL parsing errors
    }

    if (urlToken && urlToken.split('.').length === 3) {
      void exchangeSsoToken(urlToken);
    }

    const headers: Record<string, string> = {};
    if (memorySessionTokenRef.current) {
      headers.Authorization = `Bearer ${memorySessionTokenRef.current}`;
    }

    fetch('/api/auth/me', { credentials: 'include', headers })
      .then(async (res) => {
        const parsed = (await res.json().catch(() => null)) as {
          user?: NextAccountUser | null;
          ssoOrigin?: string;
          clientSeal?: string;
        } | null;
        if (parsed?.ssoOrigin) {
          ssoOriginRef.current = parsed.ssoOrigin;
        }
        if (parsed?.clientSeal) {
          setClientSeal(parsed.clientSeal);
        }
        return res.ok ? parsed : null;
      })
      .then(async (data) => {
        if (!active) return;
        if (data?.user) {
          authenticatedRef.current = true;
          setUser(data.user);
          setIsLoginModalOpen(false);
          setIsCheckingAuth(false);
          postReadyToParent(true, data.user);
          return;
        }

        // Do not clobber an in-flight or already completed parent postMessage / URL token login
        if (authenticatedRef.current || ssoTokenInFlightRef.current) {
          return;
        }

        // In top-level navigation arriving from Next (or ?auto_sso=1), sign in automatically
        let skipAutoSso = false;
        try {
          skipAutoSso = sessionStorage.getItem('nexto_skip_auto_sso') === '1';
        } catch {
          // ignore storage errors
        }

        let referrerIsNext = false;
        try {
          if (document.referrer) {
            const refOrigin = new URL(document.referrer).origin;
            const expectedOrigin = ssoOriginRef.current || 'https://next-nexto.vercel.app';
            referrerIsNext =
              refOrigin === expectedOrigin ||
              new URL(document.referrer).hostname.toLowerCase() === 'next-nexto.vercel.app';
          }
        } catch {
          // ignore referrer errors
        }

        if (!isInsideIframe() && !hasAuthError && !skipAutoSso && (referrerIsNext || hasAutoSsoParam)) {
          try {
            const origin = encodeURIComponent(window.location.origin);
            const urlRes = await fetch(`/api/auth/next/url?origin=${origin}`, {
              credentials: 'include',
              headers: withClientSealHeaders(),
            });
            const urlData = (await urlRes.json().catch(() => ({}))) as { url?: string };
            if (urlRes.ok && urlData.url) {
              window.location.assign(urlData.url);
              return;
            }
          } catch {
            // fall back to modal below
          }
        }

        if (!active || authenticatedRef.current || ssoTokenInFlightRef.current) return;
        setIsLoginModalOpen(true);
        setIsCheckingAuth(false);
      })
      .catch(() => {
        if (active && !authenticatedRef.current && !ssoTokenInFlightRef.current) {
          setIsLoginModalOpen(true);
          setIsCheckingAuth(false);
        }
      });

    return () => {
      active = false;
      window.removeEventListener('message', handleParentMessage);
    };
  }, []);

  useEffect(() => {
    if (isCheckingAuth || user || !isInsideIframe()) {
      return;
    }

    const emitReady = () => {
      if (authenticatedRef.current || ssoTokenInFlightRef.current) return;
      try {
        window.parent.postMessage(
          { type: 'NEXTO_AUTH_READY', authenticated: false },
          getParentTargetOrigin(observedParentOriginRef.current, ssoOriginRef.current),
        );
      } catch {
        // ignore postMessage errors
      }
    };

    emitReady();
    const timers = [
      window.setTimeout(emitReady, 400),
      window.setTimeout(emitReady, 1200),
      window.setTimeout(emitReady, 2500),
    ];

    return () => {
      timers.forEach((t) => window.clearTimeout(t));
    };
  }, [isCheckingAuth, user]);

  const handleLogout = useCallback(async () => {
    try {
      sessionStorage.setItem('nexto_skip_auto_sso', '1');
    } catch {
      // ignore storage errors
    }
    authenticatedRef.current = false;
    memorySessionTokenRef.current = null;
    try {
      await fetch('/api/auth/logout', {
        method: 'POST',
        credentials: 'include',
        headers: withClientSealHeaders(),
      });
    } catch {
      // ignore
    }
    setUser(null);
    setIsCodeOpen(false);
    setIsVoiceOpen(false);
    setIsSettingsOpen(false);
    setIsHistoryOpen(false);
    setIsSylhetyAIOpen(false);
    setIsLoginModalOpen(true);
  }, []);

  const initializeChat = useCallback(() => {
    try {
      const savedMessages = localStorage.getItem('nexto_chat_history');
      if (savedMessages) {
        const cleanMessages = sanitizeStoredMessages(JSON.parse(savedMessages));
        if (cleanMessages.length > 0) {
          setMessages(cleanMessages);
          setError(null);
          return;
        }
      }
      setMessages([
        { role: 'model', content: "Assalamualaikum, I'm Nexto, an assistant created by Abdullah Al Mamun. How can I help you today?" },
      ]);
      setError(null);
    } catch (e) {
      console.error(e);
      setError(e instanceof Error ? e.message : 'Failed to initialize chat history.');
    }
  }, []);

  const handleResetChat = () => {
    localStorage.removeItem('nexto_chat_history');
    setMessages([]);
    initializeChat();
  };
  
  useEffect(() => {
    initializeChat();
  }, [initializeChat]);

  useEffect(() => {
    if (messages.length > 0) {
      localStorage.setItem('nexto_chat_history', JSON.stringify(messages));
    }
  }, [messages]);

  useEffect(() => {
    try {
      localStorage.setItem('nexto_robot_brightness_v2', String(robotBrightness));
    } catch {
      // ignore storage errors
    }
    window.dispatchEvent(new CustomEvent('nexto-brightness-change', { detail: robotBrightness }));
  }, [robotBrightness]);

  useEffect(() => {
    try {
      localStorage.setItem('nexto_custom_emotes', JSON.stringify(customEmotes));
    } catch {
      // ignore storage errors
    }
  }, [customEmotes]);

  const allEmotes = React.useMemo(() => [...BUILTIN_EMOTES, ...customEmotes], [customEmotes]);

  const handleTriggerEmote = useCallback((emote: RobotEmote) => {
    setActiveEmote(emote);
    setEmoteTriggerId((n) => n + 1);
  }, []);

  const handleTriggerRandomEmote = useCallback(() => {
    if (allEmotes.length === 0) return;
    const pool = customEmotes.length > 0 ? customEmotes : allEmotes;
    const picked = pool[Math.floor(Math.random() * pool.length)];
    handleTriggerEmote(picked);
  }, [allEmotes, customEmotes, handleTriggerEmote]);

  const handleInputActivity = useCallback(() => {
    const now = Date.now();
    if (now - lastInputEmoteRef.current < 3500) return;
    lastInputEmoteRef.current = now;
    handleTriggerRandomEmote();
  }, [handleTriggerRandomEmote]);

  const handleAddCustomEmote = useCallback((emote: RobotEmote) => {
    setCustomEmotes((prev) => [...prev, emote]);
  }, []);

  const handleDeleteCustomEmote = useCallback((id: string) => {
    setCustomEmotes((prev) => prev.filter((e) => e.id !== id));
  }, []);

  useEffect(() => {
    if (chatContainerRef.current) {
      chatContainerRef.current.scrollTop = chatContainerRef.current.scrollHeight;
    }
  }, [messages, isLoading]);

  const handleSendMessage = async (userInput: string, imageBase64?: string) => {
    if (isLoading || (!userInput.trim() && !imageBase64)) return;

    setIsLoading(true);
    setError(null);
    handleTriggerRandomEmote();

    const historySnapshot = messages;
    const userMessage: Message = { role: 'user', content: userInput, image: imageBase64 };
    setMessages(prevMessages => [...prevMessages, userMessage]);

    let addedPlaceholder = false;

    try {
      const response = await fetch('/api/chat/stream', {
        method: 'POST',
        headers: withClientSealHeaders({ 'Content-Type': 'application/json' }),
        credentials: 'include',
        body: JSON.stringify({
          history: historySnapshot,
          message: userInput,
          imageBase64,
        }),
      });

      if (!response.ok) {
        let errText = `Server error (${response.status})`;
        try {
          const ct = response.headers.get('content-type') || '';
          if (ct.includes('application/json')) {
            const errJson = await response.json();
            if (errJson?.error) errText = errJson.error;
          } else {
            const rawText = await response.text();
            if (rawText) errText = rawText.slice(0, 120);
          }
        } catch {
          // ignore parse failure
        }
        throw new Error(errText);
      }

      if (!response.body) {
        throw new Error('Streaming response body is unavailable.');
      }

      let modelResponse = '';
      addedPlaceholder = true;
      setMessages(prev => [...prev, { role: 'model', content: '' }]);

      const reader = response.body.getReader();
      const decoder = new TextDecoder();
      let buffer = '';

      while (true) {
        const { done, value } = await reader.read();
        if (done) break;

        buffer += decoder.decode(value, { stream: true });
        const lines = buffer.split('\n');
        buffer = lines.pop() ?? '';

        for (const line of lines) {
          const trimmed = line.trim();
          if (!trimmed.startsWith('data:')) continue;
          const jsonStr = trimmed.slice(5).trim();
          if (!jsonStr) continue;

          let event: { text?: string; error?: string; done?: boolean };
          try {
            event = JSON.parse(jsonStr);
          } catch {
            continue;
          }
          if (event.error) {
            throw new Error(event.error);
          }
          if (event.text) {
            modelResponse += event.text;
            setMessages(prev => {
              const newMessages = [...prev];
              newMessages[newMessages.length - 1] = {
                ...newMessages[newMessages.length - 1],
                content: modelResponse,
              };
              return newMessages;
            });
          }
        }
      }
    } catch (e) {
      const errorMessage = e instanceof Error ? e.message : 'An unknown error occurred.';
      console.error(e);
      setError(`Error: ${errorMessage}`);
      setMessages(prev => {
        if (addedPlaceholder && prev.length > 0 && prev[prev.length - 1].role === 'model' && !prev[prev.length - 1].content) {
          const updated = [...prev];
          updated[updated.length - 1] = { role: 'model', content: `Sorry, I ran into an error: ${errorMessage}` };
          return updated;
        }
        return [...prev, { role: 'model', content: `Sorry, I ran into an error: ${errorMessage}` }];
      });
    } finally {
      setIsLoading(false);
    }
  };

  if (!isAuthorizedHost) {
    return (
      <div className="min-h-screen bg-slate-950 text-slate-100 flex items-center justify-center p-6 font-sans">
        <div className="max-w-sm w-full bg-slate-900 border border-slate-800 rounded-2xl p-6 text-center space-y-3 shadow-2xl">
          <h1 className="text-lg font-bold text-white">Unauthorized Domain</h1>
          <p className="text-xs text-slate-400 leading-relaxed">
            This application is protected against unauthorized cloning and can only run from its official domain.
          </p>
        </div>
      </div>
    );
  }

  if (!isAuthorizedHost) {
    return (
      <div className="min-h-screen bg-slate-950 text-slate-100 flex items-center justify-center p-6 font-sans">
        <div className="max-w-sm w-full bg-slate-900 border border-slate-800 rounded-2xl p-6 text-center space-y-3 shadow-2xl">
          <h1 className="text-lg font-bold text-white">Unauthorized Domain</h1>
          <p className="text-xs text-slate-400 leading-relaxed">
            This application is protected against unauthorized cloning and can only run from its official domain.
          </p>
        </div>
      </div>
    );
  }

  if (vercelLandingRoute) {
    return (
      <VercelIntegrationLanding
        mode={vercelLandingRoute}
        onOpenCodeIDE={() => {
          try {
            window.history.replaceState({}, '', '/');
          } catch {
            // ignore history errors
          }
          setVercelLandingRoute(null);
          setIsCodeOpen(true);
        }}
        onGoHome={() => {
          try {
            window.history.replaceState({}, '', '/');
          } catch {
            // ignore history errors
          }
          setVercelLandingRoute(null);
        }}
      />
    );
  }

  return (
    <div className="flex flex-col h-screen bg-[#F9FAFB] text-gray-800 font-sans">
      <header className="bg-white p-4 border-b border-gray-200 shadow-sm flex justify-between items-center z-[60] sticky top-0">
        <div className="flex items-center gap-2.5">
          <div className="w-12 h-14 flex-shrink-0 flex items-center justify-center">
            <ErrorBoundary fallback={<NextoLogo className="w-10 h-10" brightness={robotBrightness} />}>
              <NextoRobot3D
                state={isLoading ? 'thinking' : 'idle'}
                brightness={robotBrightness}
                activeEmote={activeEmote}
                emoteTriggerId={emoteTriggerId}
                onEmoteComplete={() => setActiveEmote(null)}
                enableOrbit={false}
                cameraDistance={4.85}
                cameraY={1.5}
                targetY={1.34}
              />
            </ErrorBoundary>
          </div>
          <div>
            <h1 className="text-xl font-bold text-gray-800">Nexto</h1>
            <div className="flex items-center gap-2">
              <p className="text-xs sm:text-sm text-gray-500 flex items-center">
                <span className="h-2 w-2 bg-green-500 rounded-full mr-1.5 animate-pulse"></span>
                {user ? `@${user.username}` : 'Your Nexto'}
              </p>
              {user && (
                <span className="text-[11px] px-2 py-0.5 rounded-full bg-blue-50 text-blue-700 border border-blue-100 font-medium hidden sm:inline-block">
                  {user.name}
                </span>
              )}
            </div>
          </div>
        </div>
        <div className="flex items-center gap-1.5 sm:gap-3">
          <button
            onClick={() => setIsCodeOpen(true)}
            className="px-2.5 py-1 text-[10px] sm:text-xs font-semibold text-white bg-slate-900 hover:bg-slate-800 transition-colors rounded-full flex items-center gap-1.5 border border-slate-700 shadow-sm whitespace-nowrap shrink-0"
            aria-label="Open Nexto Code"
          >
            <NextoLogo className="w-4 h-4" brightness={robotBrightness} />
            <span>Nexto Code</span>
          </button>
          <button 
            onClick={() => setIsSylhetyAIOpen(true)}
            className="px-2 py-1 text-[10px] sm:text-xs font-medium text-blue-600 bg-blue-50 hover:bg-blue-100 transition-colors rounded-full flex items-center gap-1 border border-blue-200 shadow-sm whitespace-nowrap shrink-0"
            aria-label="Switch to Sylhety"
          >
            <Bot size={12} />
            <span className="hidden sm:inline">Switch to Sylhety</span>
            <span className="inline sm:hidden">Sylhety</span>
          </button>
          <button 
            onClick={() => setIsHistoryOpen(true)}
            className="p-2 text-gray-500 hover:text-blue-600 transition-colors rounded-full hover:bg-blue-50"
            aria-label="View History"
          >
            <History size={24} />
          </button>
          <button 
            onClick={() => setIsSettingsOpen(true)}
            className="p-2 text-gray-500 hover:text-blue-600 transition-colors rounded-full hover:bg-blue-50"
            aria-label="Settings"
          >
            <Settings size={24} />
          </button>
          <button 
            onClick={() => setIsVoiceOpen(true)}
            className="p-2 text-gray-500 hover:text-blue-600 transition-all rounded-full hover:bg-blue-50 relative group"
            aria-label="Start Voice Chat"
          >
            {/* Volume Visualizer Rings */}
            {isVoiceOpen && (
              <>
                <div 
                  className="absolute inset-0 bg-blue-400 rounded-full opacity-20 transition-transform duration-75"
                  style={{ transform: `scale(${1 + voiceVolume / 100})` }}
                />
                <div 
                  className="absolute inset-0 bg-blue-400 rounded-full opacity-10 transition-transform duration-150"
                  style={{ transform: `scale(${1 + voiceVolume / 80})` }}
                />
              </>
            )}
            <Mic size={32} className={`relative z-10 transition-colors ${isVoiceOpen ? 'text-blue-600' : ''}`} />
          </button>
          <button onClick={handleResetChat} className="text-gray-500 hover:text-gray-800 transition-colors" aria-label="Reset Chat">
            <svg xmlns="http://www.w3.org/2000/svg" className="h-8 w-8" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}>
              <path strokeLinecap="round" strokeLinejoin="round" d="M4 4v5h5m-5-5l1.5 1.5A9 9 0 0121.5 12" />
              <path strokeLinecap="round" strokeLinejoin="round" d="M20 20v-5h-5m5 5l-1.5-1.5A9 9 0 012.5 12" />
            </svg>
          </button>
          <ProfileMenu
            user={user}
            avatarSrc={effectiveAvatar}
            onAvatarChange={handleAvatarChange}
            onOpenLogin={() => setIsLoginModalOpen(true)}
            onLogout={handleLogout}
          />
        </div>
      </header>
      
      <main ref={chatContainerRef} className="flex-1 overflow-y-auto p-4 md:p-6 space-y-6">
        {messages.map((msg, index) => (
          <ChatMessage
            key={index}
            message={msg}
            isLoading={isLoading && index === messages.length - 1}
            brightness={robotBrightness}
            activeEmote={activeEmote}
            emoteTriggerId={emoteTriggerId}
            userAvatarSrc={effectiveAvatar}
            userName={user?.name}
            userUsername={user?.username}
          />
        ))}
      </main>
      
      {error && (
        <div className="p-4 text-center text-red-600 bg-red-100 border-t border-red-200">
          {error}
        </div>
      )}

      <footer className="p-4 bg-white/80 backdrop-blur-sm border-t border-gray-200 z-20">
        <div className="max-w-3xl mx-auto">
          <ChatInput
            onSendMessage={handleSendMessage}
            isLoading={isLoading}
            onInputActivity={handleInputActivity}
          />
        </div>
      </footer>

      <VoiceAssistant 
        isOpen={isVoiceOpen} 
        onClose={() => {
          setIsVoiceOpen(false);
          setVoiceVolume(0);
        }} 
        onVolumeChange={setVoiceVolume}
        volume={appVolume}
        voiceName={selectedVoice}
        brightness={robotBrightness}
        emotes={allEmotes}
      />

      {/* History Sidebar */}
      <AnimatePresence>
        {isHistoryOpen && (
          <>
            <motion.div 
              initial={{ opacity: 0 }}
              animate={{ opacity: 1 }}
              exit={{ opacity: 0 }}
              onClick={() => setIsHistoryOpen(false)}
              className="fixed inset-0 bg-black/20 backdrop-blur-sm z-[70]"
            />
            <motion.div 
              initial={{ x: '100%' }}
              animate={{ x: 0 }}
              exit={{ x: '100%' }}
              transition={{ type: 'spring', damping: 25, stiffness: 200 }}
              className="fixed right-0 top-0 h-full w-full max-w-xs bg-white shadow-2xl z-[80] flex flex-col"
            >
              <div className="p-4 border-b flex justify-between items-center bg-gray-50">
                <h2 className="font-bold text-lg flex items-center gap-2">
                  <History size={20} /> Chat History
                </h2>
                <button onClick={() => setIsHistoryOpen(false)} className="p-1 hover:bg-gray-200 rounded-full">
                  <X size={20} />
                </button>
              </div>
              <div className="flex-1 overflow-y-auto p-4 space-y-4">
                {messages.length === 0 ? (
                  <p className="text-center text-gray-500 mt-10">No history yet.</p>
                ) : (
                  messages.map((msg, i) => (
                    <div key={i} className={`p-3 rounded-lg text-sm ${msg.role === 'user' ? 'bg-blue-50 border-l-4 border-blue-500' : 'bg-gray-50 border-l-4 border-gray-300'}`}>
                      <p className="font-semibold mb-1 uppercase text-[10px] opacity-50">{msg.role}</p>
                      <p className="line-clamp-3">{msg.content}</p>
                    </div>
                  ))
                )}
              </div>
              <div className="p-4 border-t bg-gray-50">
                <button 
                  onClick={handleResetChat}
                  className="w-full py-2 bg-red-50 text-red-600 hover:bg-red-100 rounded-lg flex items-center justify-center gap-2 transition-colors font-medium"
                >
                  <Trash2 size={18} /> Clear All History
                </button>
              </div>
            </motion.div>
          </>
        )}
      </AnimatePresence>

      {/* Settings Modal */}
      <SettingsModal
        isOpen={isSettingsOpen}
        onClose={() => setIsSettingsOpen(false)}
        appVolume={appVolume}
        onAppVolumeChange={setAppVolume}
        selectedVoice={selectedVoice}
        onSelectedVoiceChange={setSelectedVoice}
        robotBrightness={robotBrightness}
        onRobotBrightnessChange={setRobotBrightness}
        allEmotes={allEmotes}
        onAddCustomEmote={handleAddCustomEmote}
        onDeleteCustomEmote={handleDeleteCustomEmote}
        onPlayEmote={handleTriggerEmote}
        messages={messages}
      />

      {/* Sylhety AI Modal */}
      <AnimatePresence>
        {isSylhetyAIOpen && (
          <div className="fixed inset-0 flex items-center justify-center z-[9999] p-4 sm:p-6">
            {/* Backdrop */}
            <motion.div 
              initial={{ opacity: 0 }}
              animate={{ opacity: 1 }}
              exit={{ opacity: 0 }}
              onClick={() => setIsSylhetyAIOpen(false)}
              className="absolute inset-0 bg-black/60 backdrop-blur-sm"
            />
            {/* Modal */}
            <motion.div 
              initial={{ scale: 0.9, opacity: 0, y: 20 }}
              animate={{ scale: 1, opacity: 1, y: 0 }}
              exit={{ scale: 0.9, opacity: 0, y: 20 }}
              transition={{ type: "spring", damping: 25, stiffness: 300 }}
              className={`relative bg-white shadow-2xl overflow-hidden flex flex-col transition-all duration-300 ${
                isSylhetyAIFullscreen ? 'w-full h-full rounded-none' : 'w-full max-w-5xl h-[90vh] rounded-2xl'
              }`}
            >
              {/* Header */}
              <div className="bg-gray-50 p-3 border-b flex justify-between items-center shrink-0">
                <h2 className="font-bold text-gray-800 flex items-center gap-2">
                  <Bot size={20} className="text-blue-600" /> 
                  <span>Sylhety AI</span>
                </h2>
                <div className="flex items-center gap-1">
                  <a 
                    href="https://sylhety-ai.vercel.app/"
                    target="_blank"
                    rel="noopener noreferrer"
                    className="p-2 text-blue-600 hover:bg-blue-100 rounded-lg transition-colors text-xs font-medium flex items-center gap-1"
                    title="Open in new tab if it doesn't load"
                  >
                    <svg xmlns="http://www.w3.org/2000/svg" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><path d="M18 13v6a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h6"></path><polyline points="15 3 21 3 21 9"></polyline><line x1="10" y1="14" x2="21" y2="3"></line></svg>
                    <span className="hidden sm:inline">Open in New Tab</span>
                  </a>
                  <div className="w-px h-5 bg-gray-300 mx-1"></div>
                  <button 
                    onClick={() => {
                        const iframe = document.getElementById('sylhety-iframe') as HTMLIFrameElement;
                        if (iframe) iframe.src = iframe.src;
                    }} 
                    className="p-2 text-gray-600 hover:bg-gray-200 rounded-lg transition-colors"
                    title="Refresh"
                  >
                    <RefreshCw size={18} />
                  </button>
                  <button 
                    onClick={() => setIsSylhetyAIFullscreen(!isSylhetyAIFullscreen)} 
                    className="p-2 text-gray-600 hover:bg-gray-200 rounded-lg transition-colors"
                    title={isSylhetyAIFullscreen ? "Exit Fullscreen" : "Fullscreen"}
                  >
                    {isSylhetyAIFullscreen ? <Minimize2 size={18} /> : <Maximize2 size={18} />}
                  </button>
                  <div className="w-px h-5 bg-gray-300 mx-1"></div>
                  <button 
                    onClick={() => setIsSylhetyAIOpen(false)} 
                    className="p-2 text-red-600 hover:bg-red-100 rounded-lg transition-colors"
                    title="Close"
                  >
                    <X size={18} />
                  </button>
                </div>
              </div>
              
              {/* Iframe */}
              <div className="flex-1 w-full bg-white relative">
                <iframe 
                  id="sylhety-iframe"
                  src="https://sylhety-ai.vercel.app/" 
                  className="absolute inset-0 w-full h-full border-0"
                  title="Sylhety AI"
                  allow="microphone"
                />
              </div>
            </motion.div>
          </div>
        )}
      </AnimatePresence>

      {/* Nexto Code Vibe Coding IDE */}
      <NextoCodeIDE
        isOpen={isCodeOpen}
        onClose={() => setIsCodeOpen(false)}
        brightness={robotBrightness}
      />

      {/* Next SSO Session Guard */}
      {isCheckingAuth && !user && (
        <div className="fixed inset-0 bg-slate-900/35 backdrop-blur-sm flex items-center justify-center z-[100] p-4">
          <div className="bg-white rounded-2xl shadow-xl px-6 py-5 border border-slate-200 flex items-center gap-3">
            <div className="w-5 h-5 border-2 border-blue-600 border-t-transparent rounded-full animate-spin" />
            <span className="text-sm font-medium text-slate-700">Checking session...</span>
          </div>
        </div>
      )}
      <NextLoginModal
        isOpen={!isCheckingAuth && isLoginModalOpen}
        isSwitchAccount={Boolean(user)}
        onClose={() => setIsLoginModalOpen(false)}
        onLoginSuccess={(loggedInUser) => {
          setUser(loggedInUser);
          setIsLoginModalOpen(false);
        }}
        brightness={robotBrightness}
        externalError={ssoBridgeError}
      />
    </div>
  );
};

export default App;
