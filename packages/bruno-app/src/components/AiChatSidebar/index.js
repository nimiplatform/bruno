import React, { useState, useRef, useEffect, useCallback, useMemo, forwardRef } from 'react';
import { useDispatch, useSelector } from 'react-redux';
import {
  IconX,
  IconPlayerStop,
  IconCheck,
  IconCode,
  IconWand,
  IconCornerDownLeft,
  IconChevronDown,
  IconHistory,
  IconPlus,
  IconTrash,
  IconExternalLink,
  IconLayoutSidebarRightExpand
} from '@tabler/icons';
import IconSparkles from 'components/Icons/IconSparkles';
import get from 'lodash/get';
import find from 'lodash/find';
import MenuDropdown from 'ui/MenuDropdown';
import Button from 'ui/Button';
import { focusTab } from 'providers/ReduxStore/slices/tabs';
import {
  closeAiSidebar,
  popOutAiChat,
  sendAiMessage,
  stopAiStream,
  setChatBinding,
  startNewConversation,
  refreshChatHistory,
  openConversation,
  removeConversation,
  setMessageCodeStatus,
  markAiMessageDraftStatus
} from 'providers/ReduxStore/slices/chat';
import {
  updateAppCode,
  updateRequestTests,
  updateRequestScript,
  updateResponseScript,
  updateRequestDocs,
  updateRequestMethod,
  requestUrlChanged,
  setRequestHeaders,
  updateRequestBodyMode,
  updateRequestBody,
  updateFolderRequestScript,
  updateFolderResponseScript,
  updateFolderTests,
  updateFolderDocs,
  updateCollectionRequestScript,
  updateCollectionResponseScript,
  updateCollectionTests,
  updateCollectionDocs
} from 'providers/ReduxStore/slices/collections';
import { newHttpRequest, saveRequest } from 'providers/ReduxStore/slices/collections/actions';
import toast from 'react-hot-toast';
import { ASSISTANT_SLOT_ID, subscribeBrunoNimiPrivateSessionReset } from 'nimi/runtime';
import { showAiSidebar, updateIsDragging } from 'providers/ReduxStore/slices/app';
import { findItemInCollection, findItemInCollectionByPathname, isItemAFolder, isItemARequest } from 'utils/collections';
import { buildAiVariablesPayload, buildAiRequestsPayload, formatCopilotMultiplier, getAiStatus } from 'utils/ai';

import StyledWrapper from './StyledWrapper';
import DiffView from './DiffView';
import AssistantCodeBlock from './AssistantCodeBlock';
import { PROCESSING_STAGES, CONTENT_TYPE_LABELS, SUGGESTIONS_BY_TYPE, PLACEHOLDER_BY_TYPE } from './constants';
import { renderMarkdown, parseMessageSegments } from './utils';
import { getLocalStorageValue, setLocalStorageValue } from 'utils/common/localStorage';

const SELECTED_MODEL_LS_KEY = 'bruno.ai.chat.selectedModel';
const AUTO_MODEL_ID = '';

const SIDEBAR_WIDTH_LS_KEY = 'bruno.ai.chat.sidebarWidth';
const DEFAULT_SIDEBAR_WIDTH = 420;
const MIN_SIDEBAR_WIDTH = 340;
const MAX_SIDEBAR_WIDTH = 720;

const clampSidebarWidth = (value) =>
  Math.min(MAX_SIDEBAR_WIDTH, Math.max(MIN_SIDEBAR_WIDTH, value));

// The docked sidebar and the popout are different subtrees, so switching
// between them remounts this component. Keep the unsent draft here so it
// survives the pop-out/dock transition.
let draftInputCache = '';

const ToolActivityGroup = ({ activities }) => {
  if (!activities?.length) return null;
  const allDone = activities.every((a) => a.done);
  return (
    <div className={`tool-activity-log ${allDone ? 'completed' : ''}`}>
      {activities.map((activity, i) => (
        <div key={i} className={`tool-activity-item ${activity.done ? 'done' : 'active'}`}>
          <span className="tool-activity-indicator">
            {activity.done ? <IconCheck size={10} /> : <span className="tool-activity-spinner" />}
          </span>
          <span>{activity.label}{!activity.done ? '…' : ''}</span>
        </div>
      ))}
    </div>
  );
};

const buildMessageTimeline = (cleanedContent, activities) => {
  if (!activities?.length) {
    return cleanedContent ? [{ type: 'text', content: cleanedContent }] : [];
  }
  if (!cleanedContent) return [{ type: 'tools', activities }];

  const groups = [];
  for (const activity of activities) {
    const offset = Math.min(activity.textOffset || 0, cleanedContent.length);
    const last = groups[groups.length - 1];
    if (last && last.offset === offset) last.activities.push(activity);
    else groups.push({ offset, activities: [activity] });
  }

  const parts = [];
  let cursor = 0;
  for (const group of groups) {
    if (group.offset > cursor) {
      parts.push({ type: 'text', content: cleanedContent.substring(cursor, group.offset) });
    }
    parts.push({ type: 'tools', activities: group.activities });
    cursor = Math.max(cursor, group.offset);
  }
  if (cursor < cleanedContent.length) {
    parts.push({ type: 'text', content: cleanedContent.substring(cursor) });
  }
  return parts;
};

const formatRelativeTime = (timestamp) => {
  if (!timestamp) return '';
  const diff = Date.now() - timestamp;
  const minute = 60 * 1000;
  const hour = 60 * minute;
  const day = 24 * hour;
  if (diff < minute) return 'just now';
  if (diff < hour) return `${Math.floor(diff / minute)}m ago`;
  if (diff < day) return `${Math.floor(diff / hour)}h ago`;
  if (diff < 7 * day) return `${Math.floor(diff / day)}d ago`;
  return new Date(timestamp).toLocaleDateString();
};

const HistoryPopover = ({ items, activeId, onPick, onDelete, onClose }) => {
  const popoverRef = useRef(null);

  useEffect(() => {
    const handleClick = (e) => {
      if (popoverRef.current && !popoverRef.current.contains(e.target)) {
        onClose();
      }
    };
    const handleKey = (e) => {
      if (e.key === 'Escape') onClose();
    };
    // ownerDocument in the popped-out window the popover
    // lives in a different document than the one this module closed over.
    const doc = popoverRef.current?.ownerDocument || document;
    doc.addEventListener('mousedown', handleClick);
    doc.addEventListener('keydown', handleKey);
    return () => {
      doc.removeEventListener('mousedown', handleClick);
      doc.removeEventListener('keydown', handleKey);
    };
  }, [onClose]);

  return (
    <div className="history-popover" ref={popoverRef} role="menu">
      {items.length === 0 ? (
        <div className="history-popover__empty">No past conversations</div>
      ) : (
        items.map((item) => (
          <div
            key={item.id}
            className={`history-popover__item ${item.id === activeId ? 'is-active' : ''}`}
            role="menuitem"
          >
            <button className="history-popover__title" onClick={() => onPick(item.id)} title={item.title}>
              <span className="history-popover__title-text">{item.title || '(untitled)'}</span>
              <span className="history-popover__meta">{formatRelativeTime(item.updatedAt)}</span>
            </button>
            <button
              className="history-popover__delete"
              onClick={(e) => {
                e.stopPropagation(); onDelete(item.id);
              }}
              title="Delete conversation"
              aria-label="Delete conversation"
            >
              <IconTrash size={12} />
            </button>
          </div>
        ))
      )}
    </div>
  );
};

const AiChatSidebar = ({ collection, variant = 'sidebar' }) => {
  const dispatch = useDispatch();
  const isPopout = variant === 'popout';
  const [input, _setInput] = useState(() => draftInputCache);
  const setInput = useCallback((value) => {
    draftInputCache = value;
    _setInput(value);
  }, []);
  const [processingStage, setProcessingStage] = useState(null);
  const [availableModels, setAvailableModels] = useState([]);
  const [providersMap, setProvidersMap] = useState({});
  const [selectedModel, setSelectedModel] = useState(() => {
    return getLocalStorageValue(SELECTED_MODEL_LS_KEY, AUTO_MODEL_ID);
  });
  const [historyOpen, setHistoryOpen] = useState(false);
  const [sidebarWidth, setSidebarWidth] = useState(() => {
    try {
      const stored = parseInt(getLocalStorageValue(SIDEBAR_WIDTH_LS_KEY, null), 10);
      if (!Number.isNaN(stored)) return clampSidebarWidth(stored);
    } catch {}
    return DEFAULT_SIDEBAR_WIDTH;
  });
  const [resizing, setResizing] = useState(false);
  const messagesEndRef = useRef(null);
  const messagesContainerRef = useRef(null);
  const isNearBottomRef = useRef(true);
  const textareaRef = useRef(null);
  const wasLoadingRef = useRef(false);

  const isOpen = useSelector((state) => state.chat.isOpen);
  const allChats = useSelector((state) => state.chat.chats);
  const tabs = useSelector((state) => state.tabs.tabs);
  const activeTabUid = useSelector((state) => state.tabs.activeTabUid);
  const collections = useSelector((state) => state.collections.collections);
  const preferences = useSelector((state) => state.app.preferences);
  const aiEnabled = get(preferences, 'ai.enabled', false);

  const effectiveTabUid = activeTabUid || '__workspace__';
  const effectiveCollection = collection || (Array.isArray(collections) && collections.length > 0 ? collections[0] : null);
  const focusedTab = find(tabs, (t) => t.uid === activeTabUid);

  const activeItem = useMemo(() => {
    if (!focusedTab || !effectiveCollection) return null;
    const found = findItemInCollection(effectiveCollection, activeTabUid);
    if (found) return found;
    return focusedTab.pathname ? findItemInCollectionByPathname(effectiveCollection, focusedTab.pathname) : null;
  }, [focusedTab, effectiveCollection, activeTabUid]);

  const aiContext = useMemo(() => {
    if (activeItem && (isItemARequest(activeItem) || activeItem.type === 'app')) {
      return { kind: 'request', item: activeItem, pathname: activeItem.pathname || '', name: activeItem.name || 'Untitled' };
    }
    if (activeItem && isItemAFolder(activeItem)) {
      return { kind: 'folder', folder: activeItem, pathname: activeItem.pathname || '', name: activeItem.name || 'Untitled' };
    }
    if (effectiveCollection) {
      return { kind: 'collection', pathname: effectiveCollection.pathname || '', name: effectiveCollection.name || 'Untitled Collection' };
    }
    return { kind: 'workspace', pathname: '', name: 'API Architect' };
  }, [effectiveCollection, activeItem]);

  const currentChat = allChats[effectiveTabUid] || { messages: [], isLoading: false, error: null, historyList: [] };
  const { messages, isLoading, error, historyList, conversationId } = currentChat;

  useEffect(() => {
    if (!isOpen || !aiEnabled) return;
    let cancelled = false;
    getAiStatus()
      .then((status) => {
        if (cancelled) return;
        setAvailableModels(status?.availableModels || []);
        setProvidersMap(status?.providers || {});
      })
      .catch(() => {
        if (cancelled) return;
        setAvailableModels([]);
        setProvidersMap({});
      });
    return () => { cancelled = true; };
  }, [isOpen, aiEnabled, preferences?.ai]);

  useEffect(() => {
    const { ipcRenderer } = window;
    if (!ipcRenderer) return;
    const unsub = ipcRenderer.on('main:ai-status-changed', (status) => {
      setAvailableModels(status?.availableModels || []);
      setProvidersMap(status?.providers || {});
    });
    return () => unsub();
  }, []);

  useEffect(() => {
    return subscribeBrunoNimiPrivateSessionReset(() => {
      draftInputCache = '';
      _setInput('');
      setProcessingStage(null);
      setHistoryOpen(false);
    });
  }, []);

  // Auto = empty string. We don't auto-correct to the first model — let the
  // backend pick, so users get smart defaults that adapt as providers change.
  useEffect(() => {
    if (selectedModel === AUTO_MODEL_ID) return;
    if (availableModels.length === 0) return;
    if (availableModels.some((m) => m.id === selectedModel)) return;
    setSelectedModel(AUTO_MODEL_ID);
    setLocalStorageValue(SELECTED_MODEL_LS_KEY, AUTO_MODEL_ID);
  }, [availableModels, selectedModel]);

  const requestName = aiContext?.name || activeItem?.name || 'Untitled';

  const appEnabled = useMemo(() => {
    if (aiContext?.kind !== 'request' || !activeItem) return true;
    if (activeItem.type === 'app') return true;
    return activeItem.draft
      ? get(activeItem, 'draft.app.enabled', false)
      : get(activeItem, 'app.enabled', false);
  }, [aiContext?.kind, activeItem]);

  const requestMethod = useMemo(() => {
    if (aiContext?.kind === 'workspace') return 'API';
    if (aiContext?.kind === 'folder') return 'FOLDER';
    if (aiContext?.kind === 'collection') return 'ROOT';
    if (!activeItem) return 'GET';
    if (activeItem.type === 'grpc-request') return 'GRPC';
    if (activeItem.type === 'ws-request') return 'WS';
    if (activeItem.type === 'graphql-request') return 'GQL';
    if (activeItem.type === 'app') return 'APP';
    if (appEnabled) return 'APP';
    return activeItem.draft
      ? get(activeItem, 'draft.request.method', 'GET')
      : get(activeItem, 'request.method', 'GET');
  }, [aiContext?.kind, activeItem, appEnabled]);

  // contentType drives the AI prompt, the diff target, and which entry of
  // allContent the backend treats as "active". For requests it follows the
  // request-pane tab. For folders / collections we read the settings sub-tab
  // (and the inner pre/post script split for the Script sub-tab).
  const requestPaneTab = focusedTab?.requestPaneTab;
  const scriptPaneTab = focusedTab?.scriptPaneTab;
  const contentType = useMemo(() => {
    if (aiContext?.kind === 'folder') {
      const sub = collection?.folderLevelSettingsSelectedTab?.[aiContext.folder.uid];
      if (sub === 'test') return 'tests';
      if (sub === 'docs') return 'docs';
      if (sub === 'script') return scriptPaneTab === 'post-response' ? 'post-response' : 'pre-request';
      return 'pre-request';
    }
    if (aiContext?.kind === 'collection') {
      const sub = collection?.settingsSelectedTab;
      if (sub === 'tests') return 'tests';
      if (sub === 'overview') return 'docs';
      if (sub === 'script') return scriptPaneTab === 'post-response' ? 'post-response' : 'pre-request';
      return 'pre-request';
    }
    switch (requestPaneTab) {
      case 'tests': return 'tests';
      case 'script': return scriptPaneTab === 'post-response' ? 'post-response' : 'pre-request';
      case 'docs': return 'docs';
      default: return 'app';
    }
  }, [aiContext, collection?.folderLevelSettingsSelectedTab, collection?.settingsSelectedTab, requestPaneTab, scriptPaneTab]);

  // Bind the chat to the active context's pathname so the history list
  // reflects this specific request/folder/collection and persistence keys stay
  // stable across sessions. Restoring the most recent conversation happens
  // once per tab — if the user explicitly starts a new chat, we don't
  // auto-replace it.
  const restoredOnceRef = useRef({});
  useEffect(() => {
    if (!isOpen || !aiContext || !effectiveCollection) return;
    dispatch(setChatBinding({
      tabUid: effectiveTabUid,
      pathname: aiContext.pathname,
      collectionUid: effectiveCollection.uid,
      contentType
    }));
    dispatch(refreshChatHistory(effectiveTabUid));
  }, [isOpen, aiContext?.pathname, effectiveCollection?.uid, effectiveTabUid, contentType, dispatch]);

  // First-open restore: if this tab has no conversation yet and there's a
  // saved one for the same file, load the most recent.
  useEffect(() => {
    if (!isOpen || !effectiveTabUid) return;
    if (restoredOnceRef.current[effectiveTabUid]) return;
    if (currentChat.conversationId) return;
    if (currentChat.messages?.length > 0) return;
    if (!historyList || historyList.length === 0) return;
    restoredOnceRef.current[effectiveTabUid] = true;
    dispatch(openConversation(effectiveTabUid, historyList[0].id));
  }, [isOpen, effectiveTabUid, currentChat.conversationId, currentChat.messages?.length, historyList, dispatch]);

  const allContent = useMemo(() => {
    if (!aiContext) return {};
    if (aiContext.kind === 'request') {
      const item = aiContext.item;
      const draft = item.draft;
      const draftAppCode = get(item, 'draft.app.code');
      return {
        'app': draftAppCode != null ? draftAppCode : get(item, 'app.code', ''),
        'tests': draft ? get(draft, 'request.tests', '') : get(item, 'request.tests', ''),
        'pre-request': draft ? get(draft, 'request.script.req', '') : get(item, 'request.script.req', ''),
        'post-response': draft ? get(draft, 'request.script.res', '') : get(item, 'request.script.res', ''),
        'docs': draft ? get(draft, 'request.docs', '') : get(item, 'request.docs', '')
      };
    }
    if (aiContext.kind === 'folder') {
      const folder = aiContext.folder;
      const root = folder.draft || folder.root || {};
      return {
        'tests': get(root, 'request.tests', ''),
        'pre-request': get(root, 'request.script.req', ''),
        'post-response': get(root, 'request.script.res', ''),
        'docs': get(root, 'docs', '')
      };
    }
    if (aiContext.kind === 'collection' && effectiveCollection) {
      const root = effectiveCollection?.draft?.root || effectiveCollection?.root || {};
      return {
        'tests': get(root, 'request.tests', ''),
        'pre-request': get(root, 'request.script.req', ''),
        'post-response': get(root, 'request.script.res', ''),
        'docs': get(root, 'docs', '')
      };
    }
    return {};
  }, [aiContext, effectiveCollection?.draft?.root, effectiveCollection?.root]);

  const currentContent = allContent[contentType] || '';

  // requestContext (URL/method/headers/response shape) only makes sense for
  // HTTP-style request items. Folder, collection, and App chats skip it —
  // App items live under kind: 'request' but have no URL/method to surface.
  const requestContext = useMemo(() => {
    if (aiContext?.kind !== 'request' || !isItemARequest(aiContext.item)) return null;
    const item = aiContext.item;
    const draft = item.draft;
    return {
      url: draft ? get(item, 'draft.request.url', '') : get(item, 'request.url', ''),
      method: draft ? get(item, 'draft.request.method', '') : get(item, 'request.method', ''),
      headers: draft ? get(item, 'draft.request.headers', []) : get(item, 'request.headers', []),
      params: draft ? get(item, 'draft.request.params', []) : get(item, 'request.params', []),
      body: draft ? get(item, 'draft.request.body', null) : get(item, 'request.body', null),
      docs: draft ? get(item, 'draft.request.docs', null) : get(item, 'request.docs', null),
      responseStatus: get(item, 'response.status', null),
      responseData: get(item, 'response.data', null)
    };
  }, [aiContext]);

  // Variables payload is collection-scoped — works for request, folder, and
  // collection chats alike. Each entry is { name, value, scope, secret }; the
  // model gets a name-only preview in the prompt and can call search_variables
  // to fetch values (secrets come back redacted).
  const aiVariables = useMemo(() => {
    if (aiContext?.kind === 'request') return buildAiVariablesPayload(collection, aiContext.item);
    if (aiContext?.kind === 'folder') return buildAiVariablesPayload(collection, aiContext.folder);
    return buildAiVariablesPayload(collection, null);
  }, [collection, aiContext]);

  const aiRequests = useMemo(() => buildAiRequestsPayload(collection), [collection]);

  const chatsWithMessages = useMemo(() => {
    if (!collection) return [];
    return Object.entries(allChats)
      .filter(([, chat]) => chat.messages?.length > 0)
      .map(([tabUid, chat]) => {
        if (tabUid === collection.uid) {
          return { id: tabUid, name: collection.name || 'Untitled Collection', method: 'ROOT', messageCount: chat.messages.length };
        }
        const item = findItemInCollection(collection, tabUid);
        if (!item) return null;
        if (isItemAFolder(item)) {
          return { id: tabUid, name: item.name || 'Untitled', method: 'FOLDER', messageCount: chat.messages.length };
        }
        const method = item.draft
          ? get(item, 'draft.request.method', 'GET')
          : get(item, 'request.method', 'GET');
        return {
          id: tabUid,
          name: item.name || 'Untitled',
          method,
          messageCount: chat.messages.length
        };
      })
      .filter(Boolean);
  }, [allChats, collection]);

  const scrollToBottom = useCallback((behavior = 'smooth') => {
    messagesEndRef.current?.scrollIntoView({ behavior });
  }, []);

  const handleMessagesScroll = useCallback(() => {
    const el = messagesContainerRef.current;
    if (!el) return;
    isNearBottomRef.current = el.scrollHeight - el.scrollTop - el.clientHeight < 80;
  }, []);

  useEffect(() => {
    if (!isNearBottomRef.current) return;
    const behavior = messages.some((m) => m.isStreaming) ? 'auto' : 'smooth';
    scrollToBottom(behavior);
  }, [messages, scrollToBottom]);

  useEffect(() => {
    if (isOpen) textareaRef.current?.focus();
  }, [isOpen]);

  // Return focus to the prompt input when an AI response completes so
  // the user can immediately type a follow-up without clicking back in.
  useEffect(() => {
    if (wasLoadingRef.current && !isLoading && isOpen) {
      textareaRef.current?.focus();
    }
    wasLoadingRef.current = isLoading;
  }, [isLoading, isOpen]);

  // Re-measure the textarea on mount when a draft was restored from the
  // module cache (pop-out/dock remount) so it isn't stuck at one row.
  useEffect(() => {
    const el = textareaRef.current;
    if (el && el.value) {
      el.style.height = 'auto';
      el.style.height = Math.min(el.scrollHeight, 150) + 'px';
    }
  }, []);

  useEffect(() => {
    if (!resizing) return;
    const handleMouseMove = (e) => {
      e.preventDefault();
      setSidebarWidth(clampSidebarWidth(window.innerWidth - e.clientX));
    };
    const handleMouseUp = (e) => {
      e.preventDefault();
      setResizing(false);
      dispatch(updateIsDragging({ isDragging: false }));
      setSidebarWidth((width) => {
        setLocalStorageValue(SIDEBAR_WIDTH_LS_KEY, String(width));
        return width;
      });
    };
    document.addEventListener('mousemove', handleMouseMove);
    document.addEventListener('mouseup', handleMouseUp);
    return () => {
      document.removeEventListener('mousemove', handleMouseMove);
      document.removeEventListener('mouseup', handleMouseUp);
    };
  }, [resizing, dispatch]);

  const handleResizeStart = (e) => {
    e.preventDefault();
    setResizing(true);
    dispatch(updateIsDragging({ isDragging: true }));
  };

  useEffect(() => {
    if (!isLoading) {
      setProcessingStage(null);
      return;
    }
    const last = messages[messages.length - 1];
    if (last?.isStreaming && last.content) setProcessingStage('generating');
    else if (last?.isStreaming) setProcessingStage('thinking');
    else setProcessingStage('sending');
  }, [isLoading, messages]);

  const handleTextareaChange = (e) => {
    setInput(e.target.value);
    const el = textareaRef.current;
    if (el) {
      el.style.height = 'auto';
      el.style.height = Math.min(el.scrollHeight, 150) + 'px';
    }
  };

  const handleSubmit = async (e) => {
    e?.preventDefault();
    if (!input.trim() || isLoading) return;

    const text = input.trim();
    setInput('');
    setProcessingStage('sending');
    if (textareaRef.current) textareaRef.current.style.height = 'auto';

    try {
      const modelFormat = selectedModelEntry?.apiFormat || null;
      const result = await dispatch(sendAiMessage(
        effectiveTabUid,
        text,
        allContent,
        requestContext,
        selectedModel || 'nimi:assistant',
        modelFormat,
        contentType,
        aiVariables,
        appEnabled,
        aiRequests
      ));
      if (result?.connectionRequired) {
        setInput(text);
        setProcessingStage(null);
        return;
      }
      setProcessingStage('applying');
      setTimeout(() => setProcessingStage(null), 500);
    } catch (err) {
      console.error('Failed to send AI message:', err);
      setProcessingStage(null);
    }
  };

  const handleKeyDown = (e) => {
    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault();
      handleSubmit();
    }
  };

  const handleStop = () => {
    dispatch(stopAiStream(effectiveTabUid));
    setProcessingStage(null);
  };

  const handleApplyRequestDraft = async (draft, messageIndex) => {
    if (!draft) return;

    if (aiContext?.kind === 'request' && activeItem && effectiveCollection) {
      const base = { itemUid: activeItem.uid, collectionUid: effectiveCollection.uid };
      if (draft.method) {
        dispatch(updateRequestMethod({ ...base, method: draft.method, methodType: 'standard' }));
      }
      if (draft.url) {
        dispatch(requestUrlChanged({ ...base, url: draft.url }));
      }
      if (Array.isArray(draft.headers) && draft.headers.length > 0) {
        dispatch(setRequestHeaders({ ...base, headers: draft.headers }));
      }
      if (draft.bodyMode) {
        dispatch(updateRequestBodyMode({ ...base, mode: draft.bodyMode }));
      }
      if (typeof draft.body === 'string') {
        dispatch(updateRequestBody({ ...base, content: draft.body }));
      }
      if (draft.tests) {
        dispatch(updateRequestTests({ ...base, tests: draft.tests }));
      }
      if (draft.preRequestScript) {
        dispatch(updateRequestScript({ ...base, script: draft.preRequestScript }));
      }
      if (draft.postResponseScript) {
        dispatch(updateResponseScript({ ...base, script: draft.postResponseScript }));
      }
      if (draft.docs) {
        dispatch(updateRequestDocs({ ...base, docs: draft.docs }));
      }
      dispatch(markAiMessageDraftStatus({ tabUid: effectiveTabUid, messageIndex, status: 'applied' }));
      toast.success('Applied generated changes to request');
      return;
    }

    if (effectiveCollection && draft.url) {
      try {
        const reqName = draft.name || 'AI Generated Request';
        const bodyMode = draft.bodyMode || (draft.body ? 'json' : 'none');
        await dispatch(newHttpRequest({
          requestName: reqName,
          filename: reqName.replace(/[<>:"/\\|?*]+/g, '-'),
          requestType: 'http-request',
          requestUrl: draft.url,
          requestMethod: draft.method || 'GET',
          collectionUid: effectiveCollection.uid,
          headers: (draft.headers || []).map((h) => ({
            name: h.name,
            value: h.value,
            enabled: h.enabled !== false
          })),
          body: {
            mode: bodyMode,
            json: bodyMode === 'json' ? (draft.body || '') : null,
            text: bodyMode === 'text' ? (draft.body || '') : null,
            xml: bodyMode === 'xml' ? (draft.body || '') : null,
            sparql: null,
            multipartForm: [],
            formUrlEncoded: [],
            file: []
          }
        }));
        dispatch(markAiMessageDraftStatus({ tabUid: effectiveTabUid, messageIndex, status: 'applied' }));
        toast.success(`Created request "${reqName}" in ${effectiveCollection.name}`);
      } catch (err) {
        toast.error(err?.message || 'Failed to create request in collection');
      }
      return;
    }

    toast.error('Open a collection or request tab to apply generated request changes');
  };

  const handleSaveActiveRequest = () => {
    if (!activeItem || !effectiveCollection) {
      toast.error('No active request to save');
      return;
    }
    dispatch(saveRequest(activeItem.uid, effectiveCollection.uid));
  };

  const handleApplyCode = (code, originalCode, messageIndex, msgContentType, writeIndex) => {
    if (!aiContext || code == null) return;
    const targetType = msgContentType || contentType;

    // Bail if the live buffer has drifted from what the AI based the diff on.
    // The DiffView already disables the button in this case, but guarding here
    // too means the keyboard / programmatic path can't blow away local edits.
    const liveContent = allContent[targetType] || '';
    if (originalCode != null && liveContent !== originalCode) {
      return;
    }

    if (aiContext.kind === 'request' && effectiveCollection) {
      const payload = { itemUid: aiContext.item.uid, collectionUid: effectiveCollection.uid };
      switch (targetType) {
        case 'tests': dispatch(updateRequestTests({ ...payload, tests: code })); break;
        case 'pre-request': dispatch(updateRequestScript({ ...payload, script: code })); break;
        case 'post-response': dispatch(updateResponseScript({ ...payload, script: code })); break;
        case 'docs': dispatch(updateRequestDocs({ ...payload, docs: code })); break;
        default: dispatch(updateAppCode({ ...payload, code })); break;
      }
    } else if (aiContext.kind === 'folder' && effectiveCollection) {
      const payload = { folderUid: aiContext.folder.uid, collectionUid: effectiveCollection.uid };
      switch (targetType) {
        case 'tests': dispatch(updateFolderTests({ ...payload, tests: code })); break;
        case 'pre-request': dispatch(updateFolderRequestScript({ ...payload, script: code })); break;
        case 'post-response': dispatch(updateFolderResponseScript({ ...payload, script: code })); break;
        case 'docs': dispatch(updateFolderDocs({ ...payload, docs: code })); break;
        // Folders / collections have no 'app' equivalent. Bail rather than
        // marking the diff accepted when nothing was dispatched.
        default: return;
      }
    } else if (effectiveCollection) {
      const payload = { collectionUid: effectiveCollection.uid };
      switch (targetType) {
        case 'tests': dispatch(updateCollectionTests({ ...payload, tests: code })); break;
        case 'pre-request': dispatch(updateCollectionRequestScript({ ...payload, script: code })); break;
        case 'post-response': dispatch(updateCollectionResponseScript({ ...payload, script: code })); break;
        case 'docs': dispatch(updateCollectionDocs({ ...payload, docs: code })); break;
        default: return;
      }
    } else {
      return;
    }

    dispatch(setMessageCodeStatus({
      tabUid: effectiveTabUid,
      messageIndex,
      status: 'accepted',
      writeIndex
    }));
  };

  const handleRejectCode = (messageIndex, writeIndex) => {
    dispatch(setMessageCodeStatus({
      tabUid: effectiveTabUid,
      messageIndex,
      status: 'rejected',
      writeIndex
    }));
  };

  const handleNewChat = () => {
    setHistoryOpen(false);
    restoredOnceRef.current[effectiveTabUid] = true; // suppress restore
    dispatch(startNewConversation({ tabUid: effectiveTabUid, contentType }));
    textareaRef.current?.focus();
  };

  const handlePickConversation = (id) => {
    setHistoryOpen(false);
    restoredOnceRef.current[effectiveTabUid] = true;
    dispatch(openConversation(effectiveTabUid, id));
  };

  const handleDeleteConversation = (id) => {
    dispatch(removeConversation(effectiveTabUid, id));
  };

  const handleClose = () => dispatch(closeAiSidebar());
  const handleTogglePopout = () => dispatch(isPopout ? showAiSidebar() : popOutAiChat());
  const handleSwitchChat = (tabUid) => dispatch(focusTab({ uid: tabUid }));

  const handleSuggestionClick = (suggestion) => {
    setInput(suggestion);
    textareaRef.current?.focus();
  };

  const handleModelSelect = (modelId) => {
    setSelectedModel(modelId);
    setLocalStorageValue(SELECTED_MODEL_LS_KEY, modelId);
  };

  const selectedModelEntry = useMemo(() => {
    if (selectedModel === AUTO_MODEL_ID) return null;
    return availableModels.find((m) => m.id === selectedModel) || null;
  }, [availableModels, selectedModel]);

  const selectedModelLabel = useMemo(() => {
    if (!selectedModelEntry) return 'Auto';
    const suffix = selectedModelEntry.apiFormat === 'responses' ? ' · Responses API' : '';
    return `${selectedModelEntry.label}${suffix}`;
  }, [selectedModelEntry]);

  const ModelSelectorTrigger = forwardRef((props, ref) => (
    <div ref={ref} className="model-btn" {...props}>
      <IconSparkles size={14} strokeWidth={1.75} />
      <span>{selectedModelLabel}</span>
      <IconChevronDown size={12} />
    </div>
  ));
  ModelSelectorTrigger.displayName = 'ModelSelectorTrigger';

  const modelMenuItems = useMemo(() => {
    const groups = new Map();
    for (const model of availableModels) {
      const providerId = model.provider;
      if (!groups.has(providerId)) {
        groups.set(providerId, { name: providersMap[providerId]?.label || providerId, options: [] });
      }
      const usage = formatCopilotMultiplier(model.multiplier);
      groups.get(providerId).options.push({
        id: model.id,
        label: [model.label, model.apiFormat === 'responses' ? 'Responses API' : null, usage].filter(Boolean).join(' · '),
        onClick: () => handleModelSelect(model.id)
      });
    }
    return [
      {
        name: 'Default',
        options: [{ id: AUTO_MODEL_ID, label: 'Auto', onClick: () => handleModelSelect(AUTO_MODEL_ID) }]
      },
      ...groups.values()
    ];
  }, [availableModels, providersMap]);

  const hasActiveStream = messages.some((m) => m.isStreaming);

  const renderProcessingIndicator = () => {
    if (!processingStage || processingStage === 'thinking' || hasActiveStream) return null;
    const stage = PROCESSING_STAGES.find((s) => s.id === processingStage) || PROCESSING_STAGES[0];
    return (
      <div className="processing-indicator">
        <div className="processing-content">
          <div className="processing-icon">
            {stage.icon === 'sparkles' && <IconSparkles size={12} />}
            {stage.icon === 'wand' && <IconWand size={12} />}
            {stage.icon === 'code' && <IconCode size={12} />}
            {stage.icon === 'send' && <IconCornerDownLeft size={12} />}
          </div>
          <span className="processing-label">{stage.label}</span>
          <div className="processing-dots"><span></span><span></span><span></span></div>
        </div>
        <div className="processing-bar"><div className="processing-bar-fill"></div></div>
      </div>
    );
  };

  const renderMessage = (msg, index) => {
    const isUser = msg.role === 'user';
    const isStreaming = msg.isStreaming;
    const activities = msg.toolActivity || [];
    const hasPendingTool = activities.some((a) => !a.done);
    const content = msg.content || '';

    const showThinking = isStreaming && !content && activities.length === 0;
    const showWorking = isStreaming && activities.length > 0 && !hasPendingTool;
    const timeline = buildMessageTimeline(content, activities);

    return (
      <div
        key={index}
        className={`message ${msg.role} ${isStreaming ? 'streaming' : ''}`}
        data-testid="ai-sidebar-message"
        data-streaming={isStreaming ? 'true' : 'false'}
      >
        <div className="message-content">
          {isUser ? content : (
            <>
              {showThinking && (
                <div className="message-status">
                  <span className="message-status__spinner" />
                  <span>Thinking…</span>
                </div>
              )}

              {timeline.map((part, partIndex) => {
                if (part.type === 'tools') {
                  return <ToolActivityGroup key={`tools-${partIndex}`} activities={part.activities} />;
                }
                const segments = parseMessageSegments(part.content);
                const isLastTextPart = !timeline.slice(partIndex + 1).some((p) => p.type === 'text');
                return (
                  <React.Fragment key={`text-${partIndex}`}>
                    {segments.map((segment, segIndex) => {
                      const isLastSegment = isLastTextPart && segIndex === segments.length - 1;
                      if (segment.type === 'code') {
                        return (
                          <AssistantCodeBlock
                            key={`p${partIndex}-s${segIndex}`}
                            content={segment.content}
                            language={segment.language}
                            isOpen={segment.isOpen}
                            isStreaming={isStreaming}
                            isLast={isLastSegment}
                          />
                        );
                      }
                      return (
                        <div key={`p${partIndex}-s${segIndex}`} className="prose markdown-body">
                          <div dangerouslySetInnerHTML={{ __html: renderMarkdown(segment.content) }} />
                          {isStreaming && isLastSegment && <span className="cursor">|</span>}
                        </div>
                      );
                    })}
                  </React.Fragment>
                );
              })}

              {showWorking && (
                <div className="message-status">
                  <span className="message-status__spinner" />
                  <span>Working…</span>
                </div>
              )}

              {!isStreaming && msg.writes?.length > 0 && msg.writes.map((write, writeIdx) => {
                if (write.content === write.originalContent) return null;
                const liveContent = allContent[write.type] || '';
                const isStale = liveContent !== write.originalContent;
                const notRead = !write.wasRead;
                return (
                  <DiffView
                    key={`write-${writeIdx}`}
                    originalCode={write.originalContent || ''}
                    newCode={write.content}
                    contentTypeLabel={CONTENT_TYPE_LABELS[write.type] || write.type}
                    warning={
                      notRead ? 'Content was not read first — changes may overwrite unrelated edits'
                        : isStale ? 'Content has been modified since AI read it'
                          : null
                    }
                    disableAccept={isStale || notRead}
                    onAccept={() => handleApplyCode(write.content, write.originalContent, index, write.type, writeIdx)}
                    onReject={() => handleRejectCode(index, writeIdx)}
                    status={write.status}
                  />
                );
              })}

              {!isStreaming && !msg.writes && msg.code && msg.originalCode && msg.code !== msg.originalCode && (
                <DiffView
                  originalCode={msg.originalCode || ''}
                  newCode={msg.code}
                  onAccept={() => handleApplyCode(msg.code, msg.originalCode, index, msg.contentType)}
                  onReject={() => handleRejectCode(index)}
                  status={msg.codeStatus}
                />
              )}

              {!isStreaming && msg.requestDraft && (
                <div className="request-draft-card" data-testid="ai-request-draft-card">
                  <div className="request-draft-header">
                    <div className="request-draft-title">
                      {msg.requestDraft.method && (
                        <span className={`header-method method-${msg.requestDraft.method.toLowerCase()}`}>
                          {msg.requestDraft.method}
                        </span>
                      )}
                      <span className="request-draft-url">
                        {msg.requestDraft.url || msg.requestDraft.name || 'Generated Request Changes'}
                      </span>
                    </div>
                  </div>
                  <div className="request-draft-meta">
                    {Array.isArray(msg.requestDraft.headers) && msg.requestDraft.headers.length > 0 && (
                      <span>{msg.requestDraft.headers.length} header{msg.requestDraft.headers.length === 1 ? '' : 's'}</span>
                    )}
                    {msg.requestDraft.body && <span>Body ({msg.requestDraft.bodyMode || 'json'})</span>}
                    {msg.requestDraft.tests && <span>Tests</span>}
                    {msg.requestDraft.preRequestScript && <span>Pre-request</span>}
                    {msg.requestDraft.postResponseScript && <span>Post-response</span>}
                    {msg.requestDraft.docs && <span>Docs</span>}
                  </div>
                  <div className="request-draft-actions">
                    <button
                      type="button"
                      className="request-draft-btn primary"
                      data-testid="ai-apply-request"
                      onClick={() => handleApplyRequestDraft(msg.requestDraft, index)}
                    >
                      <IconCheck size={12} />
                      {msg.draftStatus === 'applied' ? 'Applied to Request' : 'Apply to Request'}
                    </button>
                    {activeItem && effectiveCollection && (
                      <button
                        type="button"
                        className="request-draft-btn secondary"
                        data-testid="ai-save-request"
                        onClick={handleSaveActiveRequest}
                      >
                        Save (.bru)
                      </button>
                    )}
                  </div>
                </div>
              )}

              {!isStreaming && msg.cancelled && (
                <div className="message-cancelled"><em>Cancelled</em></div>
              )}
            </>
          )}
        </div>
      </div>
    );
  };

  const renderEmptyState = () => {
    const architectSuggestions = [
      {
        label: 'Generate HTTP request',
        prompt: 'Generate a POST https://jsonplaceholder.typicode.com/posts JSON request with Content-Type header, sample title and body payload, and Bruno tests asserting status 201 and an id field.'
      },
      {
        label: 'Write Bruno tests',
        prompt: 'Write Bruno test() assertions verifying status code, response body structure, and response time for this request.'
      },
      {
        label: 'Explain response & errors',
        prompt: 'Explain the last HTTP response status, headers, and payload structure, and diagnose any potential issues.'
      },
      {
        label: 'Response to TypeScript & Zod',
        prompt: 'Convert this API response into TypeScript interfaces and a Zod validation schema.'
      }
    ];
    const suggestions = aiContext?.kind === 'request' && (contentType === 'pre-request' || contentType === 'post-response')
      ? (SUGGESTIONS_BY_TYPE[contentType] || architectSuggestions)
      : architectSuggestions;
    return (
      <div className="empty-state">
        <div className="empty-icon"><IconSparkles size={20} /></div>
        <h3>AI Assistant</h3>
        <p>Generate requests from natural language, cURL, or OpenAPI, write tests, explain responses, or derive TypeScript/Zod types.</p>
        <div className="suggestions">
          <p className="suggestions-title">Try asking:</p>
          <div className="suggestion-chips">
            {suggestions.map((s, i) => (
              <button key={i} className="suggestion-chip" onClick={() => handleSuggestionClick(s.prompt)}>
                {s.label}
              </button>
            ))}
          </div>
        </div>
      </div>
    );
  };

  if (!isOpen) return null;

  const placeholders = PLACEHOLDER_BY_TYPE[contentType] || {
    empty: 'Describe a request, paste cURL/OpenAPI, or ask for tests...',
    filled: 'Ask to refine this request, tests, or scripts...'
  };
  const placeholder = currentContent ? placeholders.filled : placeholders.empty;
  const historyCount = historyList?.length || 0;

  return (
    <StyledWrapper
      className={isPopout ? 'popout' : ''}
      style={isPopout ? undefined : { width: sidebarWidth }}
    >
      {!isPopout && (
        <div
          className="ai-sidebar-resize-handle"
          data-testid="ai-sidebar-resize-handle"
          onMouseDown={handleResizeStart}
          role="separator"
          aria-orientation="vertical"
          aria-label="Resize AI sidebar"
        >
          <div className="drag-border" />
        </div>
      )}
      <div className="ai-sidebar" data-testid="ai-sidebar">
        <div className="ai-sidebar-header">
          <span className="header-title">AI Assistant</span>
          <button className="icon-btn close-btn" onClick={handleClose} title="Close">
            <IconX size={14} />
          </button>
        </div>

        <div className="ai-sidebar-toolbar">
          <div className="toolbar-left">
            <span className={`header-method method-${(requestMethod || 'get').toLowerCase()}`}>{requestMethod}</span>
            <span className="header-request-name">{requestName}</span>
            {chatsWithMessages.length > 1 && (
              <MenuDropdown
                items={chatsWithMessages.map((chat) => ({
                  id: chat.id,
                  label: `${chat.method} · ${chat.name}`,
                  onClick: () => handleSwitchChat(chat.id)
                }))}
                placement="bottom-start"
                selectedItemId={activeTabUid}
              >
                <button className="chat-switcher-btn" title="Switch chat">
                  <IconChevronDown size={14} />
                </button>
              </MenuDropdown>
            )}
          </div>
          <div className="toolbar-actions">
            <button
              className="icon-btn"
              onClick={handleNewChat}
              title="New Session"
              disabled={isLoading || messages.length === 0}
            >
              <IconPlus size={14} />
            </button>
            <div className="history-wrap">
              <button
                className={`icon-btn ${historyOpen ? 'is-active' : ''}`}
                onClick={() => setHistoryOpen((v) => !v)}
                title="History"
                disabled={historyCount === 0}
              >
                <IconHistory size={14} />
              </button>
              {historyOpen && (
                <HistoryPopover
                  items={historyList || []}
                  activeId={conversationId}
                  onPick={handlePickConversation}
                  onDelete={handleDeleteConversation}
                  onClose={() => setHistoryOpen(false)}
                />
              )}
            </div>
            <button
              className="icon-btn"
              onClick={handleTogglePopout}
              title={isPopout ? 'Dock to sidebar' : 'Open in new window'}
              data-testid="ai-popout-toggle"
            >
              {isPopout ? <IconLayoutSidebarRightExpand size={14} /> : <IconExternalLink size={14} />}
            </button>
          </div>
        </div>

        <div className="ai-sidebar-messages" ref={messagesContainerRef} onScroll={handleMessagesScroll}>
          {messages.length === 0 ? renderEmptyState() : (
            <>
              {messages.map(renderMessage)}
              {renderProcessingIndicator()}
            </>
          )}
          {error && (
            <div className="error-message">
              <div className="error-icon">!</div>
              <div className="error-text">{error}</div>
            </div>
          )}
          <div ref={messagesEndRef} />
        </div>

        <div className="ai-sidebar-input">
          <div className="input-container">
            <textarea
              ref={textareaRef}
              data-testid="ai-sidebar-prompt-input"
              value={input}
              onChange={handleTextareaChange}
              onKeyDown={handleKeyDown}
              placeholder={placeholder}
              disabled={isLoading}
              rows={1}
            />
            <div className="input-actions">
              <div className="model-selector">
                <nimi-model-pill
                  slot-id="assistant"
                  data-testid="nimi-assistant-model-pill"
                >
                </nimi-model-pill>
              </div>
              {isLoading ? (
                <Button
                  variant="filled"
                  color="danger"
                  size="xs"
                  rounded="sm"
                  data-testid="ai-sidebar-stop"
                  icon={<IconPlayerStop size={12} />}
                  onClick={handleStop}
                  title="Stop generating"
                >
                  Stop
                </Button>
              ) : (
                <button
                  className="send-btn"
                  data-testid="ai-sidebar-send"
                  onClick={handleSubmit}
                  title="Send (Enter)"
                  disabled={!input.trim()}
                >
                  Send <IconCornerDownLeft size={12} />
                </button>
              )}
            </div>
          </div>
        </div>
      </div>
    </StyledWrapper>
  );
};

export default AiChatSidebar;
