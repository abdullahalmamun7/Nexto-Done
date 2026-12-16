export interface Message {
  role: 'user' | 'model';
  content: string;
  image?: string;
}

export type RobotState = 'idle' | 'listening' | 'speaking' | 'thinking' | 'connecting';

export type EyeExpression = 'normal' | 'happy' | 'wink' | 'wide';

export type BounceStyle = 'none' | 'gentle' | 'energetic' | 'spin';

export interface RobotEmote {
  id: string;
  name: string;
  icon: string;
  isCustom?: boolean;
  duration: number;
  headTiltZ: number;
  headTiltX: number;
  headTurnY: number;
  leftArmRaise: number;
  leftArmWave: boolean;
  rightArmRaise: number;
  rightArmWave: boolean;
  bounceStyle: BounceStyle;
  antennaWiggle: number;
  eyeExpression: EyeExpression;
  cheekGlow: number;
  speed: number;
}

export interface CodeAgentOperation {
  type: 'list' | 'read' | 'search' | 'create' | 'update' | 'delete' | 'install';
  path: string;
  summary?: string;
}

export interface SelectedPreviewElement {
  tagName: string;
  id?: string;
  className?: string;
  textContent?: string;
  selectorHint: string;
  outerHTMLSnippet: string;
}

export interface CodeAgentMessage {
  id: string;
  role: 'user' | 'assistant';
  content: string;
  image?: string;
  operations?: CodeAgentOperation[];
  timestamp: number;
  snapshotBefore?: Record<string, string>;
}

export interface GitHubAccount {
  id: number;
  login: string;
  name: string | null;
  avatarUrl: string;
  htmlUrl: string;
  authType: 'oauth' | 'pat';
  sessionToken: string;
}

export interface GitHubRepo {
  id: number;
  name: string;
  fullName: string;
  owner: string;
  private: boolean;
  defaultBranch: string;
  description: string | null;
  updatedAt: string;
  language: string | null;
  htmlUrl: string;
}

export interface LinkedGitHubRepo {
  owner: string;
  repo: string;
  branch: string;
  htmlUrl: string;
  private: boolean;
  accountLogin?: string;
}

export interface ConsoleEntry {
  id: string;
  level: 'log' | 'info' | 'warn' | 'error';
  text: string;
  timestamp: number;
}

export interface VibeProject {
  id: string;
  name: string;
  files: Record<string, string>;
  baselineFiles: Record<string, string>;
  chatMessages: CodeAgentMessage[];
  linkedRepo: LinkedGitHubRepo | null;
  updatedAt: number;
}
