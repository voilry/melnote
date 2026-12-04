import { View, StyleSheet, TextInput, TouchableOpacity, ScrollView, Platform, Keyboard, BackHandler, LayoutAnimation } from 'react-native';
import { useLocalSearchParams, useRouter, Stack, useFocusEffect } from 'expo-router';
import Animated, { Easing, FadeIn, FadeOut } from 'react-native-reanimated';
import { useKeyboardPadding } from '../hooks/useKeyboardPadding';
import { ThemedView } from '../components/ui/ThemedView';
import { ThemedText } from '../components/ui/ThemedText';
import { MarkdownText, type MarkdownTextHandle } from '../components/ui/MarkdownText';
import { useState, useEffect, useCallback, useRef, useMemo } from 'react';
import { PersonRepository } from '../db/repositories/PersonRepository';
import { EntryRepository } from '../db/repositories/EntryRepository';
import { Typography } from '../constants/Typography';
import { CaretLeft as ChevronLeft, Check, Pencil as Edit3, X } from '@/components/ui/Icon';
import { DeleteModal } from '../components/ui/DeleteModal';
import { AlertModal } from '../components/ui/AlertModal';
import { EditorToolbar } from '../components/ui/EditorToolbar';
import { ImageToolbar, type ImageAttrUpdate, type ImageSelection } from '../components/ui/ImageToolbar';
import { ScreenHeader } from '../components/ui/ScreenHeader';
import { ScalePressable } from '../components/ui/ScalePressable';
import { RichEditor, type EditorScrollAnchor } from '../components/ui/RichEditor';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { useEditorBridge, TenTapStartKit } from '@10play/tentap-editor';
import { markdownToHtml, htmlToMarkdown } from '../utils/markdownConverter';
import { materializeDataImages } from '../utils/media';
import { IMAGE_ALIGN_CODE } from '../utils/imageSelection';
import * as Haptics from 'expo-haptics';

import { useAppTheme } from '../hooks/useAppTheme';
import { useSettings } from '../store/SettingsContext';

const bridgeExtensions = TenTapStartKit.filter(ext => ext.name !== 'placeholder');

const countWords = (text: string) => (text.trim() ? text.trim().split(/\s+/).filter(Boolean).length : 0);

export default function EditorScreen() {
    const { id, type, edit, personId } = useLocalSearchParams();
    const router = useRouter();
    const insets = useSafeAreaInsets();
    const { colors, theme, hapticsEnabled } = useAppTheme();
    const { settings } = useSettings();
    const isNewEntry = type === 'entry' && id === 'new';

    const [content, setContent] = useState('');
    // Word count while typing. Null means "no live reading yet" — the count
    // then falls back to the saved content.
    const [liveWordCount, setLiveWordCount] = useState<number | null>(null);
    const wordCountTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
    const [title, setTitle] = useState('');
    const [originalContent, setOriginalContent] = useState('');
    const [originalTitle, setOriginalTitle] = useState('');
    const [editingTitle, setEditingTitle] = useState(false);
    const [isSaving, setIsSaving] = useState(false);
    const [isEditing, setIsEditing] = useState(isNewEntry || edit === 'true');
    const [lastUpdated, setLastUpdated] = useState<Date | null>(null);
    const [showDiscardModal, setShowDiscardModal] = useState(false);
    const [hasChanges, setHasChanges] = useState(false);
    // Incremented each time edit mode is entered; RichEditor re-converges its
    // document to the latest app state on every bump (prewarm pattern).
    const [sessionToken, setSessionToken] = useState(0);
    const [alertConfig, setAlertConfig] = useState<{ visible: boolean, title: string, description: string, type: 'success' | 'error' | 'info' | 'warning', onClose?: () => void } | null>(null);

    // Pinned while the image source sheet is open: its native Modal hides the
    // keyboard, and the toolbar unmounting on keyboard-hide would close it.
    const [imageSheetOpen, setImageSheetOpen] = useState(false);
    const { isKeyboardVisible, keyboardPadStyle, toolbarFadeStyle } = useKeyboardPadding({
        isEditing,
        bottomInset: insets.bottom,
        imageSheetOpen,
    });
    // Contextual image controls: live selection from the WebView, plus a pin
    // while one of the toolbar's own modals is open.
    const [imageSelection, setImageSelection] = useState<ImageSelection | null>(null);
    const [imageToolsPinned, setImageToolsPinned] = useState(false);
    const [imageActionTrigger, setImageActionTrigger] = useState<{ action: 'edit' | 'caption' | 'replace' | 'delete'; timestamp: number } | null>(null);
    // Fallback used while one of the toolbar's modals is open: focus changes
    // can clear the WebView selection, and the bar must not vanish mid-edit.
    const lastImageSelectionRef = useRef<ImageSelection | null>(null);
    useEffect(() => {
        if (imageSelection) lastImageSelectionRef.current = imageSelection;
    }, [imageSelection]);
    const shownImageSelection = imageSelection ?? lastImageSelectionRef.current;
    const isDataLoadedRef = useRef(false);
    const isSyncingDocRef = useRef(false);
    const viewerScrollRef = useRef<ScrollView>(null);
    const viewerScrollYRef = useRef(0);
    const markdownTextRef = useRef<MarkdownTextHandle>(null);
    const editorScrollAnchorRef = useRef<EditorScrollAnchor | null>(null);
    const [pendingEditorAnchor, setPendingEditorAnchor] = useState<EditorScrollAnchor | null>(null);
    const [pendingViewerAnchor, setPendingViewerAnchor] = useState<EditorScrollAnchor | null>(null);
    const [viewerScrollReady, setViewerScrollReady] = useState(true);
    const handleSyncingChange = useCallback((syncing: boolean) => {
        isSyncingDocRef.current = syncing;
    }, []);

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

    // editorHtml is null until SQLite data loads. The WebView is gated on this so
    // initialContent is always the real content when the WebView first boots.
    // New entries have no SQLite row yet, so they boot with an empty document.
    const [editorHtml, setEditorHtml] = useState<string | null>(isNewEntry ? markdownToHtml('') : null);

    const editor = useEditorBridge({
        autofocus: isNewEntry || edit === 'true',
        // NOTE: intentionally NO initialContent. Boot-injection proved stale
        // across save→re-edit cycles; RichEditor instead force-applies the
        // exact app-state document (expectedDoc) once the editor is provably
        // ready — one authoritative content path, no boot race.
        avoidIosKeyboard: true,
        bridgeExtensions,
        onChange: () => {
            if (!isDataLoadedRef.current || isSyncingDocRef.current) return;
            setHasChanges(true);
            // Live word count: read the text back from the editor so the
            // counter moves as you type instead of only after a save.
            // Debounced so a fast typist doesn't spam the bridge.
            if (wordCountTimer.current) clearTimeout(wordCountTimer.current);
            wordCountTimer.current = setTimeout(async () => {
                try {
                    const text = await editor.getText();
                    setLiveWordCount(countWords(text || ''));
                } catch {
                    // The bridge can time out while the WebView is busy —
                    // the next keystroke refreshes the count.
                }
            }, 250);
        }
    });

    const showAlert = (title: string, description: string, type: 'success' | 'error' | 'info' | 'warning' = 'info', onClose?: () => void) => {
        setAlertConfig({ visible: true, title, description, type, onClose });
    };

    // Live count while editing, saved count while reading. The saved count is
    // memoised so long notes are not re-split on every unrelated re-render.
    const savedWordCount = useMemo(() => countWords(content), [content]);
    const wordCount = liveWordCount ?? savedWordCount;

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

    // Leaving edit mode keeps the note open and shows the reader. Only a brand
    // new entry (which has no reader state) pops the screen.
    const exitEditMode = useCallback(() => {
        Keyboard.dismiss();
        setContent(originalContent);
        setTitle(originalTitle);
        setLiveWordCount(null);
        setHasChanges(false);
        setEditingTitle(false);
        setImageSelection(null);
        setImageActionTrigger(null);
        setImageToolsPinned(false);
        enterViewerWithAnchor(editorScrollAnchorRef.current);
    }, [originalContent, originalTitle, enterViewerWithAnchor]);

    // Hardware back mirrors the header button: discard prompt, then return to
    // the reader instead of closing the note.
    useFocusEffect(
        useCallback(() => {
            const onBackPress = () => {
                if (isEditing) {
                    if (hasChanges) {
                        Keyboard.dismiss();
                        setShowDiscardModal(true);
                    } else if (isNewEntry) {
                        return false;
                    } else {
                        exitEditMode();
                    }
                    return true;
                }
                return false;
            };

            const subscription = BackHandler.addEventListener('hardwareBackPress', onBackPress);
            return () => subscription.remove();
        }, [isEditing, hasChanges, exitEditMode, isNewEntry])
    );

    useEffect(() => {
        loadData();
        return () => {
            if (wordCountTimer.current) clearTimeout(wordCountTimer.current);
        };
    }, [id, type]);

    const loadData = async () => {
        if (!id) return;

        setLiveWordCount(null);

        if (isNewEntry) {
            // The note has no database row until the first save. Keep the
            // editor blank and let the header name field use its Untitled
            // placeholder instead of loading any existing entry.
            setContent('');
            setOriginalContent('');
            setTitle('');
            setOriginalTitle('');
            setLastUpdated(null);
            setEditorHtml(markdownToHtml(''));
            isDataLoadedRef.current = true;
            return;
        }

        if (type === 'description') {
            try {
                const p = await PersonRepository.getById(Number(id));
                if (p) {
                    const desc = p.description || '';
                    setContent(desc);
                    setOriginalContent(desc);
                    setTitle(p.name);
                    setOriginalTitle(p.name);
                    setLastUpdated(p.updatedAt);
                    setEditorHtml(markdownToHtml(desc));
                    isDataLoadedRef.current = true;
                } else {
                    // Without a loaded document the screen would sit on an empty
                    // background forever, so leave rather than look stuck.
                    showAlert('Error', 'This note could not be found.', 'error', () => router.back());
                }
            } catch (error) {
                console.error('Failed to load person description:', error);
                showAlert('Error', 'Could not open this note. Please try again.', 'error', () => router.back());
            }
        } else if (type === 'entry') {
            try {
                const e = await EntryRepository.getById(Number(id));
                if (e) {
                    setContent(e.content);
                    setOriginalContent(e.content);
                    setTitle(e.type);
                    setOriginalTitle(e.type);
                    setLastUpdated(e.createdAt);
                    setEditorHtml(markdownToHtml(e.content));
                    isDataLoadedRef.current = true;
                } else {
                    showAlert('Error', 'This note could not be found.', 'error', () => router.back());
                }
            } catch (error) {
                console.error('Failed to load entry:', error);
                showAlert('Error', 'Could not open this note. Please try again.', 'error', () => router.back());
            }
        }
    };

    const handleSave = async () => {
        if (!id) return;
        setIsSaving(true);
        try {
            const html = await editor.getHTML();
            const markdown = htmlToMarkdown(await materializeDataImages(html));

            if (isNewEntry) {
                if (!markdown.trim() && !title.trim()) {
                    return;
                }

                const personIdValue = Array.isArray(personId) ? personId[0] : personId;
                const parentPersonId = Number(personIdValue);
                if (!Number.isFinite(parentPersonId)) {
                    showAlert('Error', 'Could not determine which person this note belongs to.', 'error');
                    return;
                }

                if (hapticsEnabled && Platform.OS !== 'web') {
                    Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success);
                }

                await EntryRepository.createEntry(
                    parentPersonId,
                    title.trim() || 'Untitled',
                    markdown
                );
                Keyboard.dismiss();
                router.back();
                return;
            }

            if (hapticsEnabled && Platform.OS !== 'web') Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success);

            if (type === 'description') {
                await PersonRepository.update(Number(id), { description: markdown });
            } else if (type === 'entry') {
                await EntryRepository.updateWithType(Number(id), markdown, title.trim() || originalTitle);
            }
            setContent(markdown);
            setOriginalContent(markdown);
            setOriginalTitle(title.trim() || originalTitle);
            setLiveWordCount(null);
            // Refresh the editor-boot snapshot to the just-saved document.
            // Without this, re-entering edit mode on the same screen instance
            // boots the WebView with the PRE-save content (the stale-editor
            // bug), and saving that view would silently drop the newer text.
            setEditorHtml(markdownToHtml(markdown));
            setHasChanges(false);
            enterViewerWithAnchor(editorScrollAnchorRef.current);
            setLastUpdated(new Date());
            setImageSelection(null);
            Keyboard.dismiss();
        } catch (error) {
            console.error('Failed to save:', error);
            showAlert('Error', 'Failed to save changes', 'error');
        } finally {
            setIsSaving(false);
        }
    };

    const handleReaderContentChange = useCallback(async (newMarkdown: string) => {
        setContent(newMarkdown);
        setOriginalContent(newMarkdown);
        setEditorHtml(markdownToHtml(newMarkdown));

        if (hapticsEnabled && Platform.OS !== 'web') {
            Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light);
        }

        if (id && !isNewEntry) {
            try {
                if (type === 'description') {
                    await PersonRepository.update(Number(id), { description: newMarkdown });
                } else if (type === 'entry') {
                    await EntryRepository.updateWithType(Number(id), newMarkdown, title.trim() || originalTitle);
                }
                setLastUpdated(new Date());
            } catch (error) {
                console.error('Failed to auto-save checklist toggle in reader:', error);
            }
        }
    }, [id, isNewEntry, type, title, originalTitle, hapticsEnabled]);

    const handleBack = () => {
        if (isEditing) {
            if (hasChanges) {
                Keyboard.dismiss();
                setShowDiscardModal(true);
            } else if (isNewEntry) {
                router.back();
            } else {
                exitEditMode();
            }
        } else {
            router.back();
        }
    };

    const confirmDiscard = () => {
        setShowDiscardModal(false);
        Keyboard.dismiss();

        if (isNewEntry) {
            router.back();
            return;
        }

        exitEditMode();
    };

    // Image toolbar actions. The WebView owns the actual node transaction;
    // native mirrors the new values locally so the toolbar updates instantly.
    const handleImageUpdate = useCallback((update: ImageAttrUpdate) => {
        const attrs: Record<string, unknown> = {};
        if (update.width != null) attrs.width = update.width;
        if (update.align) attrs.height = IMAGE_ALIGN_CODE[update.align];
        if (update.title !== undefined) attrs.title = update.title;
        if (update.src) attrs.src = update.src;

        // Native modals can blur the WebView and collapse its image selection;
        // pass the pinned position so caption/edit/replace still land on the
        // image the toolbar was opened for.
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

    const renderHeader = () => (
        <ScreenHeader
            onBack={handleBack}
            backButtonIcon={isEditing ? <X size={20} color={colors.text} /> : <ChevronLeft size={22} color={colors.text} />}
            backButtonStyle={{ backgroundColor: colors.border + '20' }}
            title={undefined}
            borderBottom={false}
            bottomPadding={2}
            centerContent={
                <View style={styles.headerInfo}>
                    {isEditing && type === 'entry' && !editingTitle ? (
                        <ScalePressable
                            onPress={() => setEditingTitle(true)}
                            style={styles.titleEditRow}
                            scaleTo={0.95}
                        >
                            <ThemedText
                                type="defaultSemiBold"
                                numberOfLines={1}
                                style={{
                                    fontSize: 16,
                                    letterSpacing: -0.3,
                                    textAlign: 'center',
                                    maxWidth: 180,
                                    color: title ? colors.text : colors.secondary,
                                }}
                            >
                                {title || 'Untitled'}
                            </ThemedText>
                            <Edit3 size={12} color={colors.secondary} />
                        </ScalePressable>
                    ) : isEditing && type === 'entry' && editingTitle ? (
                        <TextInput
                            value={title}
                            onChangeText={(value) => {
                                setTitle(value);
                                if (isDataLoadedRef.current) setHasChanges(true);
                            }}
                            onBlur={() => setEditingTitle(false)}
                            autoFocus
                            placeholder="Untitled"
                            placeholderTextColor={colors.secondary}
                            style={[styles.titleInput, { color: colors.text, borderBottomColor: colors.tint, textAlign: 'center', minWidth: 120 }]}
                            selectionColor={colors.tint}
                            keyboardAppearance={theme === 'dark' ? 'dark' : 'light'}
                            maxLength={20}
                        />
                    ) : (
                        <ThemedText type="sectionHeader" numberOfLines={1} style={{ fontSize: 16, letterSpacing: -0.3, textAlign: 'center', alignSelf: 'stretch' }}>{title}</ThemedText>
                    )}
                    <ThemedText type="small" style={{ color: colors.secondary, fontSize: 10, opacity: 0.6, textAlign: 'center', marginTop: -10 }}>
                        {isEditing ? `${wordCount} words` : (lastUpdated ? `Last edited ${new Date(lastUpdated).toLocaleDateString()}` : '')}
                    </ThemedText>
                </View>
            }
            rightContent={
                isEditing ? (
                    <ScalePressable
                        onPress={handleSave}
                        disabled={isSaving}
                        style={[
                            styles.saveButton,
                            {
                                backgroundColor: hasChanges ? colors.tint : colors.border + '20',
                                opacity: isSaving ? 0.7 : 1
                            }
                        ]}
                        scaleTo={0.9}
                        hapticStyle={Haptics.ImpactFeedbackStyle.Medium}
                    >
                        <Check size={20} color={hasChanges ? colors.tintContrast : colors.secondary} weight="bold" />
                    </ScalePressable>
                ) : (
                    <ScalePressable
                        onPress={() => {
                            const localY = Math.max(0, viewerScrollYRef.current - 32);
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
                        style={[styles.iconButton, { backgroundColor: colors.tint + '10' }]}
                        innerStyle={{ borderRadius: 18 }}
                        scaleTo={0.9}
                        hapticStyle={Haptics.ImpactFeedbackStyle.Medium}
                    >
                        <Edit3 size={18} color={colors.tint} />
                    </ScalePressable>
                )
            }
        />
    );

    return (
        <ThemedView style={styles.container}>
            <View style={[{ flex: 1 }, keyboardPadStyle]}>
            <Stack.Screen options={{ headerShown: false }} />

            {renderHeader()}

            <View style={{ flex: 1 }}>
                <View style={{ flex: 1 }}>
                    {editorHtml !== null && (
                        /* The editor stays laid out at full size while reading. A
                           WebView that is laid out for the first time on entering
                           edit mode paints its default surface for a frame, which
                           showed as a grey band at the bottom of the screen.
                           The reader layer above is opaque while reading, so this
                           one only needs to be interactive in edit mode. */
                        <View
                            style={[
                                StyleSheet.absoluteFill,
                                { backgroundColor: colors.background },
                            ]}
                            pointerEvents={isEditing ? 'auto' : 'none'}
                            importantForAccessibility={isEditing ? 'auto' : 'no-hide-descendants'}
                        >
                            <RichEditor
                                editor={editor}
                                fontSize={settings.editorFontSize || 16}
                                lineHeight={Math.round((settings.editorFontSize || 16) * 1.5)}
                                horizontalPadding={20}
                                topPadding={32}
                                placeholder="Start writing..."
                                expectedDoc={editorHtml ?? undefined}
                                sessionToken={sessionToken}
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
                                ref={viewerScrollRef}
                                style={{ flex: 1, opacity: viewerScrollReady ? 1 : 0 }}
                                contentContainerStyle={[styles.scrollContent, { paddingTop: 32 }]}
                                showsVerticalScrollIndicator={false}
                                scrollEventThrottle={16}
                                onScroll={(e) => {
                                    viewerScrollYRef.current = e.nativeEvent.contentOffset.y;
                                }}
                            >
                                <View style={styles.viewContent}>
                                    <MarkdownText
                                        ref={markdownTextRef}
                                        content={content}
                                        paddingHorizontal={20}
                                        onContentChange={handleReaderContentChange}
                                        restoreAnchor={pendingViewerAnchor}
                                        onRestoreOffset={(localY) => {
                                            const y = localY <= 2 ? 0 : localY + 32;
                                            viewerScrollRef.current?.scrollTo({ y, animated: false });
                                            requestAnimationFrame(() => setViewerScrollReady(true));
                                        }}
                                        style={{
                                            fontSize: settings.editorFontSize || 16,
                                            lineHeight: Math.round((settings.editorFontSize || 16) * 1.5)
                                        }}
                                    />
                                </View>
                            </ScrollView>
                        </Animated.View>
                    )}
                </View>

                {isEditing && shownImageSelection && (imageSelection?.active || imageToolsPinned) ? (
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

            <DeleteModal
                visible={showDiscardModal}
                title="Discard Changes"
                description="Are you sure you want to discard your edits?"
                onCancel={() => setShowDiscardModal(false)}
                onDelete={confirmDiscard}
                actionLabel="Discard"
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
            </View>
            {isEditing && !(shownImageSelection && (imageSelection?.active || imageToolsPinned)) && (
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
    container: {
        flex: 1,
    },
    floatingToolbar: {
        position: 'absolute',
        left: 0,
        right: 0,
        bottom: 0,
        zIndex: 10,
    },
    iconButton: {
        width: 36,
        height: 36,
        borderRadius: 18,
        justifyContent: 'center',
        alignItems: 'center',
    },
    headerInfo: {
        alignSelf: 'stretch',
        alignItems: 'center',
        justifyContent: 'center',
    },
    titleEditRow: {
        flexDirection: 'row',
        alignItems: 'center',
        gap: 6,
    },
    titleInput: {
        fontSize: 16,
        fontFamily: Typography.fontFamily.semibold,
        borderBottomWidth: 1.5,
        paddingVertical: 0,
        minWidth: 120,
        textAlign: 'center',
    },
    saveButton: {
        width: 36,
        height: 36,
        borderRadius: 18,
        justifyContent: 'center',
        alignItems: 'center',
    },
    scrollContent: {
        // Horizontal padding is applied by MarkdownText (paddingHorizontal={20})
        // to match RichEditor's horizontalPadding={20} exactly.
        paddingTop: 20,
        paddingBottom: 80,
    },
    viewContent: {
        paddingBottom: 40,
    },
});

