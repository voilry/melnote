import { View, StyleSheet, ScrollView, Platform, Modal, Pressable, Keyboard, BackHandler, Share } from 'react-native';
import { useLocalSearchParams, useRouter, Stack, useFocusEffect } from 'expo-router';
import Animated, { Easing, FadeIn, FadeOut } from 'react-native-reanimated';
import { useKeyboardPadding } from '../../hooks/useKeyboardPadding';
import { ThemedView } from '../../components/ui/ThemedView';
import { ThemedText } from '../../components/ui/ThemedText';
import { useState, useEffect, useMemo, useRef, useCallback } from 'react';
import { JournalRepository, Journal } from '../../db/repositories/JournalRepository';
import { DesignSystem } from '../../constants/DesignSystem';
import { Typography } from '../../constants/Typography';
import { useAppTheme } from '../../hooks/useAppTheme';
import { useSettings } from '../../store/SettingsContext';
import { CaretLeft as ChevronLeft, Pencil as Edit3, Check, UserPlus, Trash as Trash2, DotsThreeVertical as MoreVertical, ShareNetwork as ShareIcon, X } from '@/components/ui/Icon';
import { Avatar } from '../../components/ui/Avatar';
import { MarkdownText, type MarkdownTextHandle } from '../../components/ui/MarkdownText';
import { DeleteModal } from '../../components/ui/DeleteModal';
import { AlertModal } from '../../components/ui/AlertModal';
import { EditorToolbar } from '../../components/ui/EditorToolbar';
import { ImageToolbar, type ImageAttrUpdate, type ImageSelection } from '../../components/ui/ImageToolbar';
import { ScreenHeader } from '../../components/ui/ScreenHeader';
import { ScalePressable } from '../../components/ui/ScalePressable';
import { RichEditor, type EditorScrollAnchor } from '../../components/ui/RichEditor';
import { MentionSuggestionBar, type MentionPerson } from '../../components/ui/MentionSuggestionBar';
import { PersonRepository } from '../../db/repositories/PersonRepository';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { useEditorBridge, TenTapStartKit } from '@10play/tentap-editor';
import { htmlToMarkdown, markdownToHtml, markdownPreviewText } from '../../utils/markdownConverter';
import { materializeDataImages } from '../../utils/media';
import { IMAGE_ALIGN_CODE } from '../../utils/imageSelection';
import { extractMentionedIds } from '../../utils/mentions';
import { runExternalActivity } from '../../utils/externalActivity';
import * as Haptics from 'expo-haptics';

const bridgeExtensions = TenTapStartKit.filter(ext => ext.name !== 'placeholder');

const formatDisplayDate = (dateStr: string) => {
    if (!dateStr) return '';
    const parts = dateStr.split('-').map(Number);
    if (parts.length >= 3 && !parts.some(isNaN)) {
        return new Date(parts[0], parts[1] - 1, parts[2]).toLocaleDateString('en-US', {
            weekday: 'long',
            month: 'long',
            day: 'numeric',
            year: 'numeric'
        });
    }
    return new Date(dateStr).toLocaleDateString('en-US', {
        weekday: 'long',
        month: 'long',
        day: 'numeric',
        year: 'numeric'
    });
};

export default function JournalEditorScreen() {
    const { id, edit, date: initialDate } = useLocalSearchParams();
    const router = useRouter();
    const insets = useSafeAreaInsets();
    const { colors, theme, hapticsEnabled } = useAppTheme();
    const { settings } = useSettings();
    const { journalFontSize, journalPadding } = settings;
    const journalId = Number(id);

    // Title is a header widget ABOVE the editor body (never part of the
    // ProseMirror document). RichEditor streams edits back via onTitleChange;
    // while the title field is focused the formatting toolbar stays hidden so
    // its commands can never apply to the body selection.
    const [titleFocused, setTitleFocused] = useState(false);

    // Title is a plain RN state value; only the BODY lives in the editor doc.
    // For a NEW journal the stub and its empty body document are built
    // synchronously so the very first render is already complete — a blank
    // first frame here leaves the WebView booting without real initialContent
    // (blank, frozen editor).
    const [journal, setJournal] = useState<Journal | null>(() => {
        if (id === 'new') {
            const dateStr = (typeof initialDate === 'string' ? (initialDate as string) : undefined) || new Date().toISOString().split('T')[0];
            return { id: 0, date: dateStr, title: '', content: '', createdAt: new Date() } as Journal;
        }
        return null;
    });
    const [taggedPeople, setTaggedPeople] = useState<any[]>([]);
    // Set when the entry cannot be read, so the screen can say so instead of
    // staying on an empty background forever.
    const [loadFailed, setLoadFailed] = useState(false);
    // @mention machinery: all connections for query filtering, plus the
    // activity-ranked subset shown for a bare '@' (most-tagged/most-reminded
    // first, via the existing getPeopleSortedByActivity system).
    const [persons, setPersons] = useState<MentionPerson[]>([]);
    const [topPersons, setTopPersons] = useState<MentionPerson[]>([]);
    const [mentionQuery, setMentionQuery] = useState<string | null>(null);
    // Same name list is handed to both the editor and the reader; deriving it
    // once keeps the arrays identity-stable across renders.
    const mentionNames = useMemo(() => persons.map(p => p.name), [persons]);

    const [isEditing, setIsEditing] = useState(() => edit === 'true' || id === 'new');
    const [title, setTitle] = useState('');
    const [content, setContent] = useState('');
    const [hasChanges, setHasChanges] = useState(false);
    const isDataLoadedRef = useRef(false);
    const isSyncingDocRef = useRef(false);
    const handleSyncingChange = useCallback((syncing: boolean) => {
        isSyncingDocRef.current = syncing;
    }, []);

        // The editor document contains ONLY the body. For a NEW journal it is
    // built synchronously (see journal init) and the WebView is gated on
    // editorHtml !== null, so initialContent is always the real content when
    // the WebView first boots.
    const [editorHtml, setEditorHtml] = useState<string | null>(() => {
        if (id === 'new') return markdownToHtml('');
        return null;
    });

    const [selectedPeople, setSelectedPeople] = useState<number[]>([]);
    // Prewarm + session machinery, mirroring editor.tsx: the editor stays
    // mounted (hidden) while reading so entering edit is instant; the token
    // forces doc/title re-convergence on each entry.
    const [sessionToken, setSessionToken] = useState(0);
    const [isSaving, setIsSaving] = useState(false);
    const [showMoreMenu, setShowMoreMenu] = useState(false);

    // Pinned while the image source sheet is open: its native Modal hides the
    // keyboard, and the toolbar unmounting on keyboard-hide would close it.
    const [imageSheetOpen, setImageSheetOpen] = useState(false);
    const { isKeyboardVisible, keyboardPadStyle, toolbarFadeStyle } = useKeyboardPadding({
        isEditing,
        bottomInset: insets.bottom,
        imageSheetOpen,
        titleFocused,
    });
    const [imageSelection, setImageSelection] = useState<ImageSelection | null>(null);
    const [imageToolsPinned, setImageToolsPinned] = useState(false);
    const [imageActionTrigger, setImageActionTrigger] = useState<{ action: 'edit' | 'caption' | 'replace' | 'delete'; timestamp: number } | null>(null);
    // See editor.tsx: keep the bar mounted across focus loss while a sheet or
    // modal owned by the image toolbar is open.
    const lastImageSelectionRef = useRef<ImageSelection | null>(null);
    useEffect(() => {
        if (imageSelection) lastImageSelectionRef.current = imageSelection;
    }, [imageSelection]);
    const shownImageSelection = imageSelection ?? lastImageSelectionRef.current;

    const handleImageSelectionChange = useCallback((selection: ImageSelection | null) => {
        if (selection?.active) {
            Keyboard.dismiss();
        }
        setImageActionTrigger(null);
        setImageSelection(selection);
    }, []);

    const handleImageAction = useCallback((action: 'edit' | 'caption' | 'replace' | 'delete') => {
        Keyboard.dismiss();
        setImageActionTrigger({ action, timestamp: Date.now() });
    }, []);

    const handleActionHandled = useCallback(() => {
        setImageActionTrigger(null);
    }, []);
    const [showDeleteModal, setShowDeleteModal] = useState(false);
    const [originalTitle, setOriginalTitle] = useState('');
    const [originalContent, setOriginalContent] = useState('');
    const [originalSelectedPeople, setOriginalSelectedPeople] = useState<number[]>([]);
    const [showDiscardModal, setShowDiscardModal] = useState(false);
    const [alertConfig, setAlertConfig] = useState<{ visible: boolean, title: string, description: string, type: 'success' | 'error' | 'info' | 'warning', onClose?: () => void } | null>(null);

    const scrollViewRef = useRef<ScrollView>(null);
    const viewerScrollYRef = useRef(0);
    const viewerTextYRef = useRef(0);
    const markdownTextRef = useRef<MarkdownTextHandle>(null);
    const editorScrollAnchorRef = useRef<EditorScrollAnchor | null>(null);
    const [pendingEditorAnchor, setPendingEditorAnchor] = useState<EditorScrollAnchor | null>(null);
    const [pendingViewerAnchor, setPendingViewerAnchor] = useState<EditorScrollAnchor | null>(null);
    const [viewerScrollReady, setViewerScrollReady] = useState(true);

    const editor = useEditorBridge({
        // New journals focus the injected TITLE header instead of the body
        // (RichEditor's journalFocusTitle); editing an existing entry focuses
        // the body directly.
        autofocus: edit === 'true' && id !== 'new',
        // NOTE: intentionally NO initialContent. RichEditor force-applies the
        // exact app-state document (expectedDoc) via setContent once the editor
        // is provably ready — one authoritative content path, no boot race.
        avoidIosKeyboard: true,
        bridgeExtensions,
        onChange: () => {
            if (isDataLoadedRef.current && !isSyncingDocRef.current) {
                setHasChanges(true);
            }
        }
    });

    const showAlert = (title: string, description: string, type: 'success' | 'error' | 'info' | 'warning' = 'info', onClose?: () => void) => {
        setAlertConfig({ visible: true, title, description, type, onClose });
    };

    const triggerHaptic = (style: Haptics.ImpactFeedbackStyle = Haptics.ImpactFeedbackStyle.Light) => {
        if (hapticsEnabled && Platform.OS !== 'web') {
            Haptics.impactAsync(style).catch(() => {});
        }
    };

    const canSave = useMemo(() => {
        if (id === 'new') {
            return true;
        }
        return hasChanges;
    }, [id, hasChanges]);

    useEffect(() => {
        if (isEditing || viewerScrollReady) return;
        const timer = setTimeout(() => setViewerScrollReady(true), 200);
        return () => clearTimeout(timer);
    }, [isEditing, viewerScrollReady]);

    const enterViewerWithAnchor = useCallback((anchor: EditorScrollAnchor | null) => {
        setPendingViewerAnchor(anchor);
        setViewerScrollReady(!anchor || anchor.blockIndex < 0);
        setIsEditing(false);
    }, []);

    // Leaving edit mode keeps the entry open and shows the reader again.
    // Shared by the header button, hardware back, and discard confirmation.
    const exitEditMode = useCallback(() => {
        Keyboard.dismiss();
        enterViewerWithAnchor(editorScrollAnchorRef.current);
        setTitleFocused(false);
        setMentionQuery(null);
        setImageSelection(null);
        setImageActionTrigger(null);
        setImageToolsPinned(false);
        setTitle(originalTitle);
        setContent(originalContent);
        setSelectedPeople(originalSelectedPeople);
        setHasChanges(false);
    }, [originalTitle, originalContent, originalSelectedPeople]);

    // Hardware back mirrors the header button. On Android this is also the
    // edge-swipe back gesture: the system routes it through the JS back
    // handler, so returning true keeps the entry on screen and drops the
    // user back into the reader instead of closing the whole journal.
    useFocusEffect(
        useCallback(() => {
            const onBackPress = () => {
                if (isEditing) {
                    if (hasChanges) {
                        Keyboard.dismiss();
                        setShowDiscardModal(true);
                    } else if (id === 'new') {
                        router.back();
                    } else {
                        exitEditMode();
                    }
                    return true;
                }
                return false;
            };

            const subscription = BackHandler.addEventListener('hardwareBackPress', onBackPress);
            return () => subscription.remove();
        }, [isEditing, hasChanges, exitEditMode, id, router])
    );

    useEffect(() => {
        loadData();
    }, [id]);

    const loadData = async () => {
        // Connections power @mention suggestions + reader highlighting.
        PersonRepository.getAll('name').then(list => {
            setPersons(list.map((p: any) => ({ id: p.id, name: p.name, avatarUri: p.avatarUri })));
        }).catch(() => { /* suggestions degrade gracefully to empty */ });
        // Activity-ranked subset for the bare-'@' suggestion state.
        PersonRepository.getPeopleSortedByActivity().then(list => {
            setTopPersons(list.slice(0, 6).map((p: any) => ({ id: p.id, name: p.name, avatarUri: p.avatarUri })));
        }).catch(() => { /* non-critical */ });

        if (id === 'new') {
            const dateStr = (initialDate as string) || new Date().toISOString().split('T')[0];
            setJournal({
                id: 0,
                date: dateStr,
                title: '',
                content: '',
                createdAt: new Date(),
            } as Journal);
            setTitle('');
            setContent('');
            setOriginalTitle('');
            setOriginalContent('');
            setSelectedPeople([]);
            setOriginalSelectedPeople([]);
            setEditorHtml(markdownToHtml(''));
            isDataLoadedRef.current = true;
            setHasChanges(false);
            return;
        }

        try {
            const j = await JournalRepository.getById(journalId);
            if (j) {
                setJournal(j);
                setTitle(j.title || '');
                setContent(j.content || '');
                setOriginalTitle(j.title || '');
                setOriginalContent(j.content || '');
                setEditorHtml(markdownToHtml(j.content || ''));
                isDataLoadedRef.current = true;
                setHasChanges(false);

                const tags = await JournalRepository.getTaggedPeople(journalId);
                setTaggedPeople(tags);
                const tagIds = tags.map((t: any) => t.person.id);
                setSelectedPeople(tagIds);
                setOriginalSelectedPeople(tagIds);
            } else {
                setLoadFailed(true);
            }
        } catch (error) {
            console.error('Failed to load journal:', error);
            setLoadFailed(true);
        }
    };

    // Image toolbar actions (see editor.tsx): WebView owns the transaction,
    // native mirrors the values so the bar reflects the change immediately.
    const handleImageUpdate = useCallback((update: ImageAttrUpdate) => {
        const attrs: Record<string, unknown> = {};
        if (update.width != null) attrs.width = update.width;
        if (update.align) attrs.height = IMAGE_ALIGN_CODE[update.align];
        if (update.title !== undefined) attrs.title = update.title;
        if (update.src) attrs.src = update.src;

        // See editor.tsx: native modals can clear the WebView image selection,
        // so replay updates against the pinned position.
        const pos = lastImageSelectionRef.current?.pos;
        const args = pos == null
            ? JSON.stringify(attrs)
            : `${JSON.stringify(attrs)}, ${pos}`;
        editor.webviewRef.current?.injectJavaScript(
            `(function(){ if (window.melnoteImageUpdate) window.melnoteImageUpdate(${args}); })(); true;`
        );

        setImageSelection(prev => prev ? {
            ...prev,
            width: update.width ?? prev.width,
            align: update.align ?? prev.align,
            caption: update.title !== undefined ? update.title : prev.caption,
            src: update.src ?? prev.src,
        } : prev);
        if (isDataLoadedRef.current) setHasChanges(true);
    }, [editor]);

    const handleImageDelete = useCallback(() => {
        const pos = lastImageSelectionRef.current?.pos;
        const posArg = pos == null ? 'null' : String(pos);
        editor.webviewRef.current?.injectJavaScript(
            `(function(){ if (window.melnoteImageDelete) window.melnoteImageDelete(${posArg}); })(); true;`
        );
        setImageActionTrigger(null);
        setImageSelection(null);
    }, [editor]);

    const handleImageDeselect = useCallback(() => {
        editor.webviewRef.current?.injectJavaScript(
            `(function(){ if (window.melnoteImageDeselect) window.melnoteImageDeselect(); })(); true;`
        );
        setImageActionTrigger(null);
        setImageSelection(null);
    }, [editor]);

    const handleSave = async () => {
        setIsSaving(true);
        if (hapticsEnabled && Platform.OS !== 'web') {
            Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success);
        }

        try {
            const html = await editor.getHTML();
            const markdown = htmlToMarkdown(await materializeDataImages(html));
            const finalTitle = title.trim() || 'Untitled';

            const mentionedIds = extractMentionedIds(markdown, persons);

            let savedId = journalId;
            const dateStr = (initialDate as string) || new Date().toISOString().split('T')[0];

            if (id === 'new') {
                if (!markdown.trim() && !title.trim()) {
                    router.back();
                    return;
                }
                const created = await JournalRepository.create({
                    title: finalTitle,
                    content: markdown,
                    date: dateStr,
                });
                savedId = created.id;
            } else {
                await JournalRepository.update(journalId, markdown, finalTitle);
            }

            await JournalRepository.setTaggedPeople(savedId, mentionedIds);

            setTitle(finalTitle);
            setContent(markdown);
            setOriginalContent(markdown);
            setOriginalTitle(finalTitle);
            setSelectedPeople(mentionedIds);
            setOriginalSelectedPeople(mentionedIds);
            setEditorHtml(markdownToHtml(markdown));
            setHasChanges(false);
            setImageSelection(null);
            Keyboard.dismiss();

            if (id === 'new') {
                router.replace(`/journal/${savedId}` as any);
            } else {
                enterViewerWithAnchor(editorScrollAnchorRef.current);
                const updated = await JournalRepository.getById(savedId);
                if (updated) {
                    setJournal(updated);
                }
                const tags = await JournalRepository.getTaggedPeople(savedId);
                setTaggedPeople(tags);
            }
        } catch (error) {
            console.error('Failed to save journal:', error);
            showAlert('Error', 'Failed to save journal entry.', 'error');
        } finally {
            setIsSaving(false);
        }
    };

    const handleReaderContentChange = useCallback(async (newMarkdown: string) => {
        setContent(newMarkdown);
        setOriginalContent(newMarkdown);
        setEditorHtml(markdownToHtml(newMarkdown));

        if (hapticsEnabled && Platform.OS !== 'web') {
            Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light).catch(() => {});
        }

        if (journalId && id !== 'new') {
            try {
                await JournalRepository.update(journalId, newMarkdown, (title || journal?.title) ?? undefined);
                const updated = await JournalRepository.getById(journalId);
                if (updated) {
                    setJournal(updated);
                }
            } catch (error) {
                console.error('Failed to auto-save checklist toggle in journal reader:', error);
            }
        }
        // The title is part of what gets written here, so it has to be read
        // from the latest render - otherwise a checklist toggle in the reader
        // would write back the title as it was before the last edit.
    }, [journalId, id, hapticsEnabled, title, journal]);

    const handleDelete = async (silent = false) => {
        if (id === 'new') {
            router.back();
            return;
        }

        try {
            await JournalRepository.delete(journalId);
            if (!silent && hapticsEnabled && Platform.OS !== 'web') {
                Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success);
            }
            router.back();
        } catch (error) {
            console.error('Failed to delete journal:', error);
            if (!silent) {
                showAlert('Error', 'Failed to delete journal entry.', 'error');
            }
        }
    };

    const handleMenuPress = () => {
        triggerHaptic();
        setShowMoreMenu(true);
    };

    const handleShare = async () => {
        if (!journal) return;
        setTimeout(async () => {
            try {
                triggerHaptic();
                const shareTitle = title.trim() ? `${title.trim()}\n` : '';
                // The share sheet takes the app off the screen. Announcing it
                // stops the app lock from springing up on the way back.
                await runExternalActivity(() => Share.share({
                    message: `${shareTitle}Date: ${journal.date}\n\n${markdownPreviewText(content)}`,
                }, {
                    dialogTitle: `Share: ${title || 'Journal Entry'}`,
                }));
            } catch (error) {
                console.log('Share error:', error);
            }
        }, 100);
    };

    if (!journal) {
        return (
            <ThemedView style={[styles.container, loadFailed && styles.notFound]}>
                <Stack.Screen options={{ headerShown: false }} />
                {loadFailed && (
                    <>
                        <ThemedText style={styles.notFoundTitle}>Journal entry unavailable</ThemedText>
                        <ThemedText style={[styles.notFoundBody, { color: colors.textSecondary }]}>
                            This entry may have been deleted, or something went wrong while reading it.
                        </ThemedText>
                        <ScalePressable
                            onPress={() => {
                                if (router.canGoBack()) router.back();
                                else router.replace('/');
                            }}
                            style={[styles.notFoundButton, { backgroundColor: colors.tint }]}
                            innerStyle={{ borderRadius: 18 }}
                            scaleTo={0.96}
                            accessibilityRole="button"
                            accessibilityLabel="Go back"
                        >
                            <ThemedText style={[styles.notFoundButtonText, { color: colors.tintContrast }]}>
                                Go back
                            </ThemedText>
                        </ScalePressable>
                    </>
                )}
            </ThemedView>
        );
    }

    const formattedDate = formatDisplayDate(journal.date);

    return (
        <ThemedView style={styles.container}>
            <View style={[{ flex: 1 }, keyboardPadStyle]}>
            <Stack.Screen options={{ headerShown: false }} />

            <ScreenHeader
                onBack={() => {
                    if (isEditing) {
                        if (hasChanges) {
                            Keyboard.dismiss();
                            setShowDiscardModal(true);
                        } else if (id === 'new') {
                            router.back();
                        } else {
                            exitEditMode();
                        }
                    } else if (!content.trim() && !title.trim()) {
                        handleDelete(true);
                    } else {
                        router.back();
                    }
                }}
                backButtonIcon={isEditing ? <X size={20} color={colors.text} /> : <ChevronLeft size={22} color={colors.text} />}
                backButtonStyle={{ backgroundColor: colors.border + '20' }}
                title={undefined}
                borderBottom={false}
                bottomPadding={2}
                rightContent={
                    <View style={styles.headerActions}>
                        {!isEditing ? (
                            <>
                                <ScalePressable
                                    onPress={() => {
                                        const localY = Math.max(0, viewerScrollYRef.current - viewerTextYRef.current);
                                        const anchor = viewerScrollYRef.current <= 2
                                            ? { blockIndex: -1, ratio: 0 }
                                            : (markdownTextRef.current?.getScrollAnchor(localY) ?? null);
                                        setPendingEditorAnchor(anchor);
                                        editorScrollAnchorRef.current = anchor;
                                        if (anchor) {
                                            editor.webviewRef.current?.injectJavaScript(
                                                `(function(){ if (window.melnoteScrollToAnchor) window.melnoteScrollToAnchor(${anchor.blockIndex}, ${anchor.ratio}); })(); true;`
                                            );
                                        }
                                        setIsEditing(true);
                                        setSessionToken(t => t + 1);
                                        setHasChanges(false);
                                        setImageSelection(null);
                                    }}
                                    style={[styles.headerButton, { backgroundColor: colors.border + '20' }]}
                                    innerStyle={{ borderRadius: 18 }}
                                >
                                    <Edit3 size={18} color={colors.text} />
                                </ScalePressable>
                                <ScalePressable onPress={handleMenuPress} style={[styles.headerButton, { marginLeft: 8, backgroundColor: colors.border + '20' }]} innerStyle={{ borderRadius: 18 }}>
                                    <MoreVertical size={20} color={colors.text} />
                                </ScalePressable>
                            </>
                        ) : (
                            <ScalePressable
                                onPress={handleSave}
                                disabled={isSaving || !canSave}
                                style={[
                                    styles.headerButton,
                                    {
                                        backgroundColor: canSave ? colors.tint : colors.border + '20',
                                        opacity: isSaving ? 0.7 : 1
                                    }
                                ]}
                                innerStyle={{ borderRadius: 18 }}
                            >
                                <Check size={20} color={canSave ? colors.tintContrast : colors.secondary} weight="bold" />
                            </ScalePressable>
                        )}
                    </View>
                }
            />

            <View style={{ flex: 1 }}>
                <View style={{ flex: 1 }}>
                    {/*
                        PREWARM (mirrors editor.tsx): the editor stays mounted and
                        laid out at full size while reading, so tapping Edit is
                        instant — no boot delay, no placeholder flash, and no
                        first-layout surface paint (the old grey band). The reader
                        layer above is opaque while reading, so this one only needs
                        to be interactive in edit mode.
                        sessionToken makes every entry re-converge body
                        (expectedDoc sync) AND the injected title header
                        (RichEditor's title re-sync) to current RN state.
                    */}
                    {editorHtml !== null && (
                        <View
                            key={String(id)}
                            style={[
                                StyleSheet.absoluteFill,
                                {
                                    paddingHorizontal: journalPadding,
                                    backgroundColor: colors.background,
                                },
                            ]}
                            pointerEvents={isEditing ? 'auto' : 'none'}
                            importantForAccessibility={isEditing ? 'auto' : 'no-hide-descendants'}
                        >
                            {/* Date + Title are plain header widgets ABOVE the editor body
                                (injected by RichEditor, scrolling together with it). The title
                                is an independent contenteditable field — its value streams back
                                through onTitleChange and can never be structurally deleted. */}
                            <RichEditor
                                editor={editor}
                                fontSize={journalFontSize || 16}
                                lineHeight={Math.round((journalFontSize || 16) * 1.6)}
                                horizontalPadding={0}
                                topPadding={0}
                                placeholder="Pour your thoughts..."
                                journalMeta
                                journalDate={formattedDate}
                                journalTitle={title}
                                expectedDoc={editorHtml ?? undefined}
                                sessionToken={sessionToken}
                                onMentionQuery={setMentionQuery}
                                mentionNames={mentionNames}
                                onTitleChange={(t) => {
                                    setTitle(t);
                                    if (isDataLoadedRef.current && !isSyncingDocRef.current && t !== originalTitle) {
                                        setHasChanges(true);
                                    }
                                }}
                                onTitleFocusChange={setTitleFocused}
                                journalFocusTitle={id === 'new'}
                                onImageSelectionChange={handleImageSelectionChange}
                                onImageAction={handleImageAction}
                                onSyncingChange={handleSyncingChange}
                                onScrollAnchorChange={(anchor) => {
                                    editorScrollAnchorRef.current = anchor;
                                }}
                                initialScrollAnchor={pendingEditorAnchor}
                            />
                        </View>
                    )}

                    {/* Reader: fades out to reveal the editor and fades back in
                        when editing ends. It unmounts while editing, so it costs
                        nothing per keystroke. */}
                    {!isEditing && (
                        <Animated.View
                            entering={FadeIn.duration(250).easing(Easing.bezier(0.05, 0.7, 0.1, 1.0))}
                            exiting={FadeOut.duration(250).easing(Easing.bezier(0.05, 0.7, 0.1, 1.0))}
                            style={[StyleSheet.absoluteFill, { backgroundColor: colors.background }]}
                            pointerEvents={isEditing ? 'none' : 'auto'}
                            importantForAccessibility={isEditing ? 'no-hide-descendants' : 'auto'}
                        >
                            <ScrollView
                                ref={scrollViewRef}
                                style={[styles.scrollView, { opacity: viewerScrollReady ? 1 : 0 }]}
                                contentContainerStyle={[
                                    styles.content,
                                    { paddingHorizontal: journalPadding }
                                ]}
                                showsVerticalScrollIndicator={false}
                                scrollEventThrottle={16}
                                onScroll={(e) => {
                                    viewerScrollYRef.current = e.nativeEvent.contentOffset.y;
                                }}
                            >
                                <ThemedText type="tiny" style={styles.fullDate}>{formattedDate}</ThemedText>

                                {journal.title ? (
                                    <ThemedText type="display" style={styles.viewerTitle}>{journal.title}</ThemedText>
                                ) : null}
                                <View
                                    style={styles.viewerText}
                                    onLayout={(e) => {
                                        viewerTextYRef.current = e.nativeEvent.layout.y;
                                    }}
                                >
                                    {/* paddingHorizontal=0 matches RichEditor's horizontalPadding={0};
                                        the ScrollView's contentContainerStyle provides the outer padding. */}
                                    <MarkdownText
                                        ref={markdownTextRef}
                                        content={content}
                                        paddingHorizontal={0}
                                        onContentChange={handleReaderContentChange}
                                        mentionNames={mentionNames}
                                        restoreAnchor={pendingViewerAnchor}
                                        onRestoreOffset={(localY) => {
                                            const y = localY <= 2 ? 0 : viewerTextYRef.current + localY;
                                            scrollViewRef.current?.scrollTo({ y, animated: false });
                                            requestAnimationFrame(() => setViewerScrollReady(true));
                                        }}
                                        style={{
                                            fontSize: journalFontSize || 16,
                                            lineHeight: Math.round((journalFontSize || 16) * 1.6)
                                        }}
                                    />
                                </View>

                                {/* Tagged People Section */}
                                <View style={styles.tagsContainer}>
                                    <View style={styles.sectionHeader}>
                                        <UserPlus size={16} color={colors.secondary} weight="fill" />
                                        <ThemedText type="sectionHeader" style={styles.sectionTitle}>Connections Mentioned</ThemedText>
                                    </View>

                                    <View style={styles.tagsFlexGrid}>
                                        {taggedPeople.length > 0 ? (
                                            taggedPeople.map((t: any) => (
                                                <ScalePressable
                                                    key={t.person.id}
                                                    onPress={() => router.push({ pathname: '/person/[id]', params: { id: t.person.id } })}
                                                    style={[styles.personTag, { backgroundColor: colors.surface, marginBottom: 12 }]}
                                                    innerStyle={{ borderRadius: 14 }}
                                                >
                                                    <Avatar name={t.person.name} uri={t.person.avatarUri} size={30} />
                                                    <ThemedText style={styles.tagName}>{t.person.name}</ThemedText>
                                                </ScalePressable>
                                            ))
                                        ) : (
                                            <View style={styles.emptyTagsContainer}>
                                                <ThemedText type="small" style={{ color: colors.secondary, textAlign: 'center', opacity: 0.6 }}>No connections mentioned</ThemedText>
                                                <ThemedText type="tiny" style={{ color: colors.secondary, textAlign: 'center', opacity: 0.4, marginTop: 4 }}>use @ to mention</ThemedText>
                                            </View>
                                        )}
                                    </View>
                                </View>
                            </ScrollView>
                        </Animated.View>
                    )}
                </View>

                {isEditing && isKeyboardVisible && !titleFocused && mentionQuery !== null && (
                    <MentionSuggestionBar
                        query={mentionQuery}
                        persons={persons}
                        topPersons={topPersons}
                        onPick={(person) => {
                            // Replace the partial '@query' before the caret with
                            // the full '@Name ' token, then record the person in
                            // the existing tagged-people system.
                            //
                            // Hardened against the two known failure modes:
                            //  - selection lost / span mismatch -> ABORT (never
                            //    insert blindly at an unknown caret)
                            //  - Android Fabric can execute injected scripts
                            //    twice -> 400ms same-key debounce
                            const personName = person.name;
                            const safeName = JSON.stringify(personName);
                            editor.webviewRef.current?.injectJavaScript(`
                                (function () {
                                    var KEY = '_melnoteMentionPickAt';
                                    var now = Date.now();
                                    if (window[KEY] && now - window[KEY] < 400) return;
                                    window[KEY] = now;

                                    if (window.melnoteInsertMention) {
                                        var ok = window.melnoteInsertMention(${safeName});
                                        if (ok) return;
                                    }

                                    var sel = window.getSelection();
                                    if (!sel || !sel.rangeCount) return;
                                    var range = sel.getRangeAt(0);
                                    var node = range.startContainer;
                                    if (node && node.nodeType === 1) {
                                        node = node.childNodes[range.startOffset - 1] || node.lastChild || node;
                                    }
                                    if (!node || node.nodeType !== 3) return;
                                    var M_WORD = new RegExp('(?:^|[\\\\s\\\\n\\\\r\\\\u200B\\\\uFEFF])@([^\\\\s@\\\\u200B\\\\uFEFF]{0,24})$');
                                    var M_TOKEN = new RegExp('@([^@\\\\n\\\\r\\\\u200B\\\\uFEFF]{0,48})$');
                                    var before = String(node.textContent || '').slice(0, range.startOffset);
                                    var length = 0;
                                    var w = before.match(M_WORD);
                                    if (w) {
                                        length = w[1].length + 1;
                                    } else {
                                        // Multi-word mention ("@Andrea Justi"):
                                        // only treat the token as replaceable
                                        // when it is a prefix of a known name.
                                        var t = before.match(M_TOKEN);
                                        if (!t || !t[1] || /\\s$/.test(t[1])) return;
                                        var needle = t[1].replace(/\\s+/g, ' ').trim().toLowerCase();
                                        var names = window.melnoteMentionNames || [];
                                        var known = false;
                                        for (var ni = 0; ni < names.length; ni++) {
                                            var nm = String(names[ni] || '').replace(/\\s+/g, ' ').trim().toLowerCase();
                                            if (nm.indexOf(needle) === 0) { known = true; break; }
                                        }
                                        if (!known) return;
                                        length = t[1].length + 1;
                                    }
                                    var r = document.createRange();
                                    r.setStart(node, range.startOffset - length);
                                    r.setEnd(node, range.startOffset);
                                    sel.removeAllRanges();
                                    sel.addRange(r);
                                    document.execCommand('insertText', false, '@' + ${safeName} + ' ');
                                })();
                                true;
                            `);
                            setSelectedPeople(prev => (prev.includes(person.id) ? prev : [...prev, person.id]));
                            if (isDataLoadedRef.current) setHasChanges(true);
                            setMentionQuery(null);
                        }}
                    />
                )}
                {isEditing && !titleFocused && shownImageSelection && (imageSelection?.active || imageToolsPinned) ? (
                    <ImageToolbar
                        selection={shownImageSelection}
                        triggerAction={imageActionTrigger}
                        onActionHandled={handleActionHandled}
                        onUpdate={handleImageUpdate}
                        onDelete={handleImageDelete}
                        onDeselect={handleImageDeselect}
                        onSheetOpenChange={setImageToolsPinned}
                    />
                ) : null}
            </View>

            {/* More Options Menu */}
            <Modal visible={showMoreMenu} transparent animationType="fade" statusBarTranslucent>
                <Pressable
                    style={[styles.modalOverlay, { backgroundColor: 'rgba(0,0,0,0.3)' }]}
                    onPress={() => setShowMoreMenu(false)}
                >
                    <View style={[styles.menuContent, { top: insets.top + 56, backgroundColor: colors.card, ...DesignSystem.shadows.lg }]}>
                        <ScalePressable
                            style={styles.menuItem}
                            onPress={() => {
                                setShowMoreMenu(false);
                                handleShare();
                            }}
                            innerStyle={{ borderRadius: 12 }}
                        >
                            <ShareIcon size={18} color={colors.text} weight="fill" />
                            <ThemedText style={styles.menuText}>Share</ThemedText>
                        </ScalePressable>

                        <View style={{ height: 1, backgroundColor: colors.border, opacity: 0.6, marginHorizontal: 8 }} />

                        <ScalePressable
                            style={styles.menuItem}
                            onPress={() => {
                                setShowMoreMenu(false);
                                setShowDeleteModal(true);
                            }}
                            innerStyle={{ borderRadius: 12 }}
                        >
                            <Trash2 size={18} color={colors.error} weight="fill" />
                            <ThemedText style={[styles.menuText, { color: colors.error }]}>Delete</ThemedText>
                        </ScalePressable>
                    </View>
                </Pressable>
            </Modal>

            <DeleteModal
                visible={showDeleteModal}
                title="Delete Entry"
                description="This action cannot be undone. Permanent wipe?"
                onCancel={() => setShowDeleteModal(false)}
                onDelete={() => {
                    setShowDeleteModal(false);
                    handleDelete(true);
                }}
            />

            <AlertModal
                visible={alertConfig?.visible || false}
                title={alertConfig?.title || ''}
                description={alertConfig?.description || ''}
                type={alertConfig?.type}
                onClose={() => {
                    const cb = alertConfig?.onClose;
                    setAlertConfig(null);
                    if (cb) cb();
                }}
            />

            <DeleteModal
                visible={showDiscardModal}
                title="Discard Changes"
                description="Are you sure you want to discard your edits?"
                onCancel={() => setShowDiscardModal(false)}
                onDelete={() => {
                    setShowDiscardModal(false);
                    Keyboard.dismiss();
                    if (id === 'new') {
                        router.back();
                    } else {
                        exitEditMode();
                    }
                }}
                actionLabel="Discard"
            />
            </View>
            {isEditing && !titleFocused && !(shownImageSelection && (imageSelection?.active || imageToolsPinned)) && (
                <Animated.View
                    style={[styles.floatingToolbar, toolbarFadeStyle]}
                    pointerEvents={isKeyboardVisible || imageSheetOpen ? 'auto' : 'none'}
                >
                    <EditorToolbar editor={editor} onSheetOpenChange={setImageSheetOpen} />
                </Animated.View>
            )}
        </ThemedView>
    );
}

const styles = StyleSheet.create({
    container: { flex: 1 },
    floatingToolbar: {
        position: 'absolute',
        left: 0,
        right: 0,
        bottom: 0,
        zIndex: 10,
    },
    headerButton: {
        width: 36,
        height: 36,
        borderRadius: 18,
        justifyContent: 'center',
        alignItems: 'center',
    },
    headerActions: {
        flexDirection: 'row',
        alignItems: 'center',
    },
    notFound: {
        alignItems: 'center',
        justifyContent: 'center',
        padding: 28,
    },
    notFoundTitle: {
        fontSize: 20,
        lineHeight: 26,
        letterSpacing: -0.4,
        textAlign: 'center',
        fontFamily: Typography.fontFamily.serif,
    },
    notFoundBody: {
        marginTop: 8,
        fontSize: 13.5,
        lineHeight: 19,
        textAlign: 'center',
        fontFamily: Typography.fontFamily.regular,
    },
    notFoundButton: {
        marginTop: 20,
        paddingHorizontal: 22,
        paddingVertical: 12,
        borderRadius: 18,
    },
    notFoundButtonText: {
        fontSize: 14.5,
        fontFamily: Typography.fontFamily.bold,
    },
    scrollView: {
        flex: 1,
    },
    content: {
        paddingHorizontal: 28,
        paddingTop: 12,
        paddingBottom: 250,
    },
    fullDate: {
        opacity: 0.4,
        fontFamily: Typography.fontFamily.bold,
        textTransform: 'uppercase',
        letterSpacing: 1.5,
        marginBottom: 12,
    },
    viewerTitle: {
        marginBottom: 16,
        letterSpacing: -0.5,
    },
    viewerText: {
        paddingBottom: 40,
    },
    tagsContainer: {
        marginTop: 64,
        borderTopWidth: 1,
        borderTopColor: 'rgba(128,128,128,0.1)',
        paddingTop: 28,
    },
    sectionHeader: {
        flexDirection: 'row',
        alignItems: 'center',
        marginBottom: 20,
    },
    sectionTitle: {
        marginLeft: 8,
        fontSize: 18,
        opacity: 0.8,
    },
    tagsFlexGrid: {
        flexDirection: 'row',
        flexWrap: 'wrap',
    },
    emptyTagsContainer: {
        width: '100%',
        alignItems: 'center',
        justifyContent: 'center',
        paddingVertical: 16,
    },
    personTag: {
        flexDirection: 'row',
        alignItems: 'center',
        paddingVertical: 6,
        paddingHorizontal: 10,
        borderRadius: 14,
        marginRight: 10,
        borderWidth: 0,
        borderColor: 'transparent',
    },
    tagName: {
        marginLeft: 8,
        fontFamily: Typography.fontFamily.semibold,
        fontSize: 14,
    },
    modalOverlay: {
        flex: 1,
        justifyContent: 'center',
        paddingHorizontal: 20,
    },
    menuContent: {
        position: 'absolute',
        top: 100,
        right: 20,
        minWidth: 180,
        borderRadius: 16,
        padding: 6,
        overflow: 'hidden',
    },
    menuItem: {
        flexDirection: 'row',
        alignItems: 'center',
        paddingVertical: 12,
        paddingHorizontal: 16,
        borderRadius: 12,
    },
    menuText: {
        marginLeft: 12,
        fontSize: 15,
        fontFamily: Typography.fontFamily.semibold,
    },
});
