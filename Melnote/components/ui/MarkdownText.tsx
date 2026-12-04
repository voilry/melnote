import React, { useImperativeHandle } from 'react';
import { View, StyleSheet, Text, Platform, Image, Pressable, type LayoutChangeEvent } from 'react-native';
import type { EditorScrollAnchor } from './RichEditor';
import { ThemedText } from './ThemedText';
import { useAppTheme } from '../../hooks/useAppTheme';
import { Typography } from '../../constants/Typography';
import { escapedMentionPatterns } from '../../utils/mentions';
import { mediaUri } from '../../utils/media';
import { ImageViewer, type ViewerImage } from './ImageViewer';
import { Check } from './Icon';
import { parseMarkdownImage, type ImageAlign, type MarkdownImageInfo } from '../../utils/markdownConverter';

interface MarkdownTextProps {
    content: string;
    style?: any;
    /**
     * Horizontal padding applied to the container. Must exactly match the
     * RichEditor's `horizontalPadding` so words wrap at the same position
     * in Read and Edit modes (journal passes 0 + outer padding; editor.tsx
     * passes 20).
     */
    paddingHorizontal?: number;
    /**
     * Connection names to highlight as @mentions. When provided, any
     * "@Full Name" whose name matches one of these entries renders in the
     * tint color (journal reader). Omitted elsewhere — plain text stays.
     */
    mentionNames?: string[];
    /** Optional callback when a checklist item is toggled by user in reader. */
    onToggleTask?: (lineIndex: number, newChecked: boolean) => void;
    /** Optional callback when markdown content changes due to checklist toggling. */
    onContentChange?: (newContent: string) => void;
    /** Optional anchor to restore when the viewer mounts/lays out. */
    restoreAnchor?: EditorScrollAnchor | null;
    /** Called with the Y offset inside MarkdownText once the target block lays out. */
    onRestoreOffset?: (localY: number) => void;
}

export interface MarkdownTextHandle {
    getScrollAnchor: (localScrollY: number) => EditorScrollAnchor;
}

/**
 * A note image inside the reader. Width is a percentage of the content column
 * and alignment mirrors the editor (left / center / right). Dimensions are
 * read asynchronously so the layout doesn't jump from a wrong default once the
 * bitmap arrives. Captions render underneath and are also shown in the viewer.
 */
const ALIGN_SELF: Record<ImageAlign, 'flex-start' | 'center' | 'flex-end'> = {
    left: 'flex-start',
    center: 'center',
    right: 'flex-end',
};

// Cache natural aspect ratios by URI so re-opening a note never flashes a
// mismatched 4:3 placeholder crop ("zoom-in then snap back") before getSize resolves.
const imageRatioCache = new Map<string, number>();

const MarkdownImage: React.FC<{ info: MarkdownImageInfo; onPress: () => void; onLayout?: (e: LayoutChangeEvent) => void }> = React.memo(({ info, onPress, onLayout }) => {
    const { colors } = useAppTheme();
    const uri = mediaUri(info.src);
    const [ratio, setRatio] = React.useState<number | null>(() => imageRatioCache.get(uri) ?? null);

    React.useEffect(() => {
        const cached = imageRatioCache.get(uri);
        if (cached) {
            setRatio(cached);
            return;
        }
        let alive = true;
        Image.getSize(
            uri,
            (width, height) => {
                if (alive && width > 0 && height > 0) {
                    const next = width / height;
                    imageRatioCache.set(uri, next);
                    setRatio(next);
                }
            },
            () => { }
        );
        return () => { alive = false; };
    }, [uri]);

    const width = Math.max(20, Math.min(100, info.width || 100));
    const captionAlign = info.align === 'left' ? 'left' : info.align === 'right' ? 'right' : 'center';

    return (
        <View
            onLayout={onLayout}
            style={[
                styles.imageBlock,
                { width: `${width}%`, alignSelf: ALIGN_SELF[info.align] || 'center' },
            ]}
        >
            <Pressable
                onPress={onPress}
                accessibilityRole="imagebutton"
                accessibilityLabel={info.caption || info.alt || 'Note image'}
            >
                <Image
                    source={{ uri }}
                    style={[
                        styles.image,
                        { aspectRatio: ratio ?? 4 / 3, opacity: ratio === null ? 0 : 1 },
                    ]}
                    resizeMode="contain"
                    onLoad={(e) => {
                        const src = e.nativeEvent?.source;
                        if (src && src.width > 0 && src.height > 0) {
                            const next = src.width / src.height;
                            imageRatioCache.set(uri, next);
                            if (ratio !== next) setRatio(next);
                        }
                    }}
                />
            </Pressable>
            {info.caption ? (
                <ThemedText
                    style={[styles.imageCaption, { color: colors.secondary, textAlign: captionAlign }]}
                >
                    {info.caption}
                </ThemedText>
            ) : null}
        </View>
    );
});

export const MarkdownText = React.forwardRef<MarkdownTextHandle, MarkdownTextProps>(({
    content,
    style,
    paddingHorizontal = 0,
    mentionNames,
    onToggleTask,
    onContentChange,
    restoreAnchor,
    onRestoreOffset,
}, ref) => {
    const { colors, theme } = useAppTheme();
    const isDark = theme === 'dark';
    const tickColor = isDark ? '#000000' : '#ffffff';
    const blockLayoutsRef = React.useRef<Map<number, { y: number; height: number }>>(new Map());
    const blockCountRef = React.useRef(0);
    const restoredAnchorKeyRef = React.useRef<string | null>(null);

    React.useEffect(() => {
        blockLayoutsRef.current.clear();
        restoredAnchorKeyRef.current = null;
    }, [content]);

    useImperativeHandle(ref, () => ({
        getScrollAnchor: (localScrollY: number): EditorScrollAnchor => {
            if (localScrollY <= 2) return { blockIndex: -1, ratio: 0 };
            const count = blockCountRef.current;
            if (count === 0) return { blockIndex: -1, ratio: 0 };
            let chosenIndex = 0;
            let chosenRatio = 0;
            for (let i = 0; i < count; i++) {
                const layout = blockLayoutsRef.current.get(i);
                if (!layout) continue;
                if (layout.y + layout.height > localScrollY + 2) {
                    chosenIndex = i;
                    const h = layout.height || 1;
                    chosenRatio = Math.max(0, Math.min(1, (localScrollY - layout.y) / h));
                    break;
                }
                chosenIndex = i;
                chosenRatio = 0;
            }
            return { blockIndex: chosenIndex, ratio: chosenRatio };
        },
    }), []);

    const tryRestoreAnchor = React.useCallback((blockIdx: number) => {
        if (!restoreAnchor || !onRestoreOffset) return;
        const key = `${restoreAnchor.blockIndex}:${restoreAnchor.ratio.toFixed(3)}`;
        if (restoredAnchorKeyRef.current === key) return;
        if (restoreAnchor.blockIndex < 0) {
            restoredAnchorKeyRef.current = key;
            onRestoreOffset(0);
            return;
        }
        const targetIdx = Math.min(restoreAnchor.blockIndex, Math.max(0, blockCountRef.current - 1));
        if (blockIdx !== targetIdx) return;
        const layout = blockLayoutsRef.current.get(targetIdx);
        if (!layout) return;
        restoredAnchorKeyRef.current = key;
        onRestoreOffset(Math.max(0, layout.y + (restoreAnchor.ratio || 0) * layout.height));
    }, [restoreAnchor, onRestoreOffset]);

    const handleBlockLayout = React.useCallback((blockIdx: number, e: LayoutChangeEvent) => {
        const { y, height } = e.nativeEvent.layout;
        blockLayoutsRef.current.set(blockIdx, { y, height });
        tryRestoreAnchor(blockIdx);
    }, [tryRestoreAnchor]);

    const handleToggleTask = (lineIdx: number, currentlyChecked: boolean) => {
        if (onToggleTask) {
            onToggleTask(lineIdx, !currentlyChecked);
        }
        if (onContentChange) {
            const rawLines = content.split(/\r\n|\r|\n/);
            if (lineIdx >= 0 && lineIdx < rawLines.length) {
                const targetLine = rawLines[lineIdx];
                const updatedLine = targetLine.replace(
                    /^(\s*([*\-]\s+)?)\[([ xX])\]/,
                    `$1[${currentlyChecked ? ' ' : 'x'}]`
                );
                rawLines[lineIdx] = updatedLine;
                onContentChange(rawLines.join('\n'));
            }
        }
    };

    // Reader image paging: one shared viewer for every image in the entry.
    // The rendered lines, the image list and the line -> image-position map
    // all come from ONE pass over the document, so they can never disagree.
    // Building the list separately let the viewer clamp an out-of-range
    // index back to image 1 when you tapped a later image.
    const { lines, imageLineIndex, viewerImages } = React.useMemo(() => {
        const lines = content.split(/\r\n|\r|\n/);
        const imageLineIndex = new Map<number, number>();
        const viewerImages: ViewerImage[] = [];

        lines.forEach((line, lineIndex) => {
            const image = parseMarkdownImage(line.trim());
            if (!image) return;
            imageLineIndex.set(lineIndex, viewerImages.length);
            viewerImages.push({ uri: mediaUri(image.src), caption: image.caption });
        });

        return { lines, imageLineIndex, viewerImages };
    }, [content]);
    const [viewerIndex, setViewerIndex] = React.useState<number | null>(null);

    // Mention matcher: longest-name-first alternation of the provided
    // connection names. Rebuilt only when the name list identity changes.
    const mentionRegex = React.useMemo(() => {
        const escaped = escapedMentionPatterns(mentionNames || []);
        if (escaped.length === 0) return null;
        try {
            return new RegExp(`(@(?:${escaped.join('|')}))(?=$|[^\\w'’-])`, 'gi');
        } catch {
            return null;
        }
    }, [mentionNames]);

    const parseLine = (rawLine: string, index: number, onBlockLayout: (e: LayoutChangeEvent) => void) => {
        const cleaned = rawLine.replace(/\r/g, '');
        const line = cleaned.trim();
        // Blank markdown lines are paragraph separators — paragraph margins
        // already provide the rhythm; rendering them adds phantom gaps.
        if (!line) {
            // But if the user intentionally had whitespace (spaces/tabs) on this line to skip a line:
            if (cleaned.length > 0) {
                const baseLH = (style && typeof style.lineHeight === 'number') ? style.lineHeight : 26;
                return <View key={index} onLayout={onBlockLayout} style={{ height: baseLH + 4 }} />;
            }
            return null;
        }

        // Handle explicit empty line / space spacer (&nbsp;, <br>)
        if (line === '&nbsp;' || line === '&#160;' || line === '\u00a0' || line === '<br>' || line === '<br/>' || line === '<br />') {
            const baseLH = (style && typeof style.lineHeight === 'number') ? style.lineHeight : 26;
            return <View key={index} onLayout={onBlockLayout} style={{ height: baseLH + 4 }} />;
        }
        // Handle images — block-level, own line (matches the converter).
        const image = parseMarkdownImage(line);
        if (image) {
            const position = imageLineIndex.get(index) ?? 0;
            return <MarkdownImage key={index} info={image} onLayout={onBlockLayout} onPress={() => setViewerIndex(position)} />;
        }

        // Handle Horizontal Rule — explicit check first, then regex fallback
        if (line === '---' || line === '___' || /^[-*_]{3,}$/.test(line)) {
            return (
                <View key={index} onLayout={onBlockLayout} style={[styles.divider, { backgroundColor: colors.border }]} />
            );
        }
        // Handle Headings
        if (line.startsWith('# ')) {
            return (
                <ThemedText key={index} onLayout={onBlockLayout} style={[styles.h1, { color: colors.text }]}>
                    {renderInline(line.substring(2), [styles.h1, { color: colors.text }])}
                </ThemedText>
            );
        }
        if (line.startsWith('## ')) {
            return (
                <ThemedText key={index} onLayout={onBlockLayout} style={[styles.h2, { color: colors.text }]}>
                    {renderInline(line.substring(3), [styles.h2, { color: colors.text }])}
                </ThemedText>
            );
        }
        if (line.startsWith('### ')) {
            return (
                <ThemedText key={index} onLayout={onBlockLayout} style={[styles.h3, { color: colors.text }]}>
                    {renderInline(line.substring(4), [styles.h3, { color: colors.text }])}
                </ThemedText>
            );
        }

        // Handle Blockquotes
        if (line.startsWith('> ')) {
            const inlineBase = [styles.paragraph, { color: colors.secondary }, style, { marginBottom: 0 }];
            return (
                <View key={index} onLayout={onBlockLayout} style={[styles.blockquote, { borderLeftColor: colors.tint + '60', backgroundColor: colors.tint + '10' }]}>
                    <ThemedText style={inlineBase}>
                        {renderInline(line.substring(2), inlineBase)}
                    </ThemedText>
                </View>
            );
        }


        // Handle Checkboxes (GFM: '- [ ] ', '- [x] ', '* [ ] ', '* [x] ', '[ ] ', '[x] ')
        // MUST run BEFORE bullet list check so '- [ ] ' is recognized as a task, not bullet
        const taskMatch = line.match(/^([*\-]\s+)?\[([ xX])\]\s*(.*)$/);
        if (taskMatch) {
            const isChecked = taskMatch[2].toLowerCase() === 'x';
            const taskText = taskMatch[3];
            const inlineBase = [
                styles.paragraph,
                { color: colors.text },
                isChecked && { opacity: 0.6, textDecorationLine: 'line-through' },
                style,
                { marginBottom: 0, flex: 1 },
            ];
            return (
                <View key={index} onLayout={onBlockLayout} style={styles.listItem}>
                    <Pressable
                        onPress={() => handleToggleTask(index, isChecked)}
                        hitSlop={8}
                        disabled={!onToggleTask && !onContentChange}
                        accessibilityRole="checkbox"
                        accessibilityState={{ checked: isChecked }}
                        style={[
                            styles.checkbox,
                            isChecked
                                ? [styles.checkboxChecked, { backgroundColor: colors.tint, borderColor: colors.tint }]
                                : { borderColor: colors.secondary },
                        ]}
                    >
                        {isChecked && <Check size={11} color={tickColor} weight="bold" />}
                    </Pressable>
                    <ThemedText style={inlineBase}>
                        {renderInline(taskText, inlineBase)}
                    </ThemedText>
                </View>
            );
        }

        // Handle Bullets
        if (line.startsWith('- ') || line.startsWith('* ')) {
            const inlineBase = [styles.paragraph, { color: colors.text }, style, { marginBottom: 0, flex: 1 }];
            return (
                <View key={index} onLayout={onBlockLayout} style={styles.listItem}>
                    <ThemedText style={[styles.paragraph, { color: colors.tint, marginRight: 8 }, style, { marginBottom: 0 }]}>•</ThemedText>
                    <ThemedText style={inlineBase}>
                        {renderInline(line.substring(2), inlineBase)}
                    </ThemedText>
                </View>
            );
        }

        // Handle Ordered Lists — mirrors markdownConverter's /^(\d+)\.\s+/ rule
        // so numbered entries render as lists in both the editor and reader.
        const orderedMatch = line.match(/^(\d+)\.\s+(.*)$/);
        if (orderedMatch) {
            const inlineBase = [styles.paragraph, { color: colors.text }, style, { marginBottom: 0, flex: 1 }];
            return (
                <View key={index} onLayout={onBlockLayout} style={styles.listItem}>
                    <ThemedText style={[styles.paragraph, { color: colors.tint, marginRight: 8 }, style, { marginBottom: 0 }]}>{orderedMatch[1]}.</ThemedText>
                    <ThemedText style={inlineBase}>
                        {renderInline(orderedMatch[2], inlineBase)}
                    </ThemedText>
                </View>
            );
        }

        return (
            <ThemedText key={index} onLayout={onBlockLayout} style={[styles.paragraph, { color: colors.text }, style]}>
                {renderInline(line, [styles.paragraph, { color: colors.text }, style])}
            </ThemedText>
        );
    };

    const renderInlineMd = (text: string, baseStyle?: any): React.ReactNode => {
        const parts: React.ReactNode[] = [];
        let lastIdx = 0;

        // Regex for Bold+Italic (***), Bold (**), Italic (*), Strikethrough (~~), Inline Code (`)
        // Order matters: *** must match before ** and *
        const regex = /(\*\*\*.*?\*\*\*|\*\*.*?\*\*|\*.*?\*|~~.*?~~|`.*?`)/g;
        let match;

        while ((match = regex.exec(text)) !== null) {
            // Text before match
            if (match.index > lastIdx) {
                parts.push(text.substring(lastIdx, match.index));
            }
            const matchStr = match[0];
            const mIdx = match.index;

            if (matchStr.startsWith('***') && matchStr.endsWith('***') && matchStr.length >= 6) {
                const inner = matchStr.substring(3, matchStr.length - 3);
                parts.push(
                    <Text
                        key={`bi-${mIdx}`}
                        allowFontScaling={false}
                        maxFontSizeMultiplier={1}
                        style={[
                            baseStyle,
                            {
                                fontFamily: Typography.fontFamily.boldItalic,
                                fontWeight: undefined,
                                fontStyle: undefined,
                            },
                        ]}
                    >
                        {renderInlineMd(inner, baseStyle)}
                    </Text>
                );
            } else if (matchStr.startsWith('**') && matchStr.endsWith('**') && matchStr.length >= 4) {
                const inner = matchStr.substring(2, matchStr.length - 2);
                parts.push(
                    <Text
                        key={`b-${mIdx}`}
                        allowFontScaling={false}
                        maxFontSizeMultiplier={1}
                        style={[
                            baseStyle,
                            {
                                fontFamily: Typography.fontFamily.bold,
                                fontWeight: undefined,
                            },
                        ]}
                    >
                        {renderInlineMd(inner, baseStyle)}
                    </Text>
                );
            } else if (matchStr.startsWith('*') && matchStr.endsWith('*') && matchStr.length >= 2) {
                const inner = matchStr.substring(1, matchStr.length - 1);
                parts.push(
                    <Text
                        key={`i-${mIdx}`}
                        allowFontScaling={false}
                        maxFontSizeMultiplier={1}
                        style={[
                            baseStyle,
                            {
                                fontFamily: Typography.fontFamily.italic,
                                fontStyle: undefined,
                            },
                        ]}
                    >
                        {renderInlineMd(inner, baseStyle)}
                    </Text>
                );
            } else if (matchStr.startsWith('~~') && matchStr.endsWith('~~') && matchStr.length >= 4) {
                const inner = matchStr.substring(2, matchStr.length - 2);
                parts.push(
                    <Text
                        key={`s-${mIdx}`}
                        allowFontScaling={false}
                        maxFontSizeMultiplier={1}
                        style={[
                            baseStyle,
                            {
                                textDecorationLine: 'line-through',
                                opacity: 0.7,
                            },
                        ]}
                    >
                        {renderInlineMd(inner, baseStyle)}
                    </Text>
                );
            } else if (matchStr.startsWith('`') && matchStr.endsWith('`') && matchStr.length >= 2) {
                parts.push(
                    <Text
                        key={`c-${mIdx}`}
                        allowFontScaling={false}
                        maxFontSizeMultiplier={1}
                        style={[baseStyle, styles.inlineCode, { backgroundColor: colors.surface, color: colors.tint }]}
                    >
                        {` ${matchStr.substring(1, matchStr.length - 1)} `}
                    </Text>
                );
            }
            lastIdx = regex.lastIndex;
        }

        if (lastIdx < text.length) {
            parts.push(text.substring(lastIdx));
        }

        return parts.length > 0 ? parts : text;
    };

    // Outer inline pass: highlights @Name mentions (when a name list is
    // provided) and renders markdown styling inside the remaining segments.
    const renderInline = (text: string, baseStyle?: any) => {
        if (!mentionRegex) return renderInlineMd(text, baseStyle);
        const out: any[] = [];
        let lastIdx = 0;
        const re = new RegExp(mentionRegex.source, 'gi');
        let m;
        while ((m = re.exec(text)) !== null) {
            if (m.index > lastIdx) {
                out.push(renderInlineMd(text.substring(lastIdx, m.index), baseStyle));
            }
            out.push(
                <Text key={`mention-${m.index}`} allowFontScaling={false} maxFontSizeMultiplier={1} style={[baseStyle, { color: colors.tint, fontFamily: Typography.fontFamily.semibold, fontStyle: 'normal', textDecorationLine: 'none' }]}>
                    {/* Reader shows just the colored name — the '@' is an
                        editing affordance and stays editor-only. */}
                    {m[0].slice(1)}
                </Text>
            );
            lastIdx = m.index + m[0].length;
            if (m[0].length === 0) re.lastIndex++;
        }
        if (lastIdx < text.length) {
            out.push(renderInlineMd(text.substring(lastIdx), baseStyle));
        }
        return out.length > 0 ? out : text;
    };

    const renderedBlocks: React.ReactNode[] = [];
    let nextBlockIdx = 0;
    let inCodeBlock = false;
    let codeBlockLines: string[] = [];
    let codeBlockStartIdx = 0;

    const flushCodeBlock = (keyIndex: number, blockLines: string[]) => {
        const blockIdx = nextBlockIdx++;
        renderedBlocks.push(
            <View
                key={`codeblock-${keyIndex}`}
                onLayout={(e) => handleBlockLayout(blockIdx, e)}
                style={[styles.codeBlock, { backgroundColor: colors.surface }]}
            >
                <Text
                    allowFontScaling={false}
                    maxFontSizeMultiplier={1}
                    style={[styles.codeBlockText, { color: colors.text }]}
                >
                    {blockLines.join('\n')}
                </Text>
            </View>
        );
    };

    for (let i = 0; i < lines.length; i++) {
        const raw = lines[i];
        const cleaned = raw.replace(/\r/g, '');
        const trimmed = cleaned.trim();
        if (trimmed.startsWith('```')) {
            if (!inCodeBlock) {
                inCodeBlock = true;
                codeBlockLines = [];
                codeBlockStartIdx = i;
            } else {
                inCodeBlock = false;
                flushCodeBlock(codeBlockStartIdx, codeBlockLines);
                codeBlockLines = [];
            }
            continue;
        }
        if (inCodeBlock) {
            codeBlockLines.push(cleaned);
            continue;
        }
        if (!trimmed && cleaned.length === 0) continue;

        const blockIdx = nextBlockIdx++;
        renderedBlocks.push(parseLine(raw, i, (e) => handleBlockLayout(blockIdx, e)));
    }
    if (inCodeBlock) {
        flushCodeBlock(codeBlockStartIdx, codeBlockLines);
    }
    blockCountRef.current = nextBlockIdx;

    const handleContainerLayout = React.useCallback(() => {
        if (!restoreAnchor || !onRestoreOffset) return;
        const targetIdx = restoreAnchor.blockIndex < 0
            ? -1
            : Math.min(restoreAnchor.blockIndex, Math.max(0, blockCountRef.current - 1));
        tryRestoreAnchor(targetIdx);
    }, [restoreAnchor, onRestoreOffset, tryRestoreAnchor]);

    return (
        <View
            onLayout={handleContainerLayout}
            style={[styles.container, { paddingHorizontal: paddingHorizontal ?? 0 }]}
        >
            {renderedBlocks}
            <ImageViewer
                visible={viewerIndex !== null}
                images={viewerImages}
                initialIndex={viewerIndex ?? 0}
                onClose={() => setViewerIndex(null)}
            />
        </View>
    );
});

const styles = StyleSheet.create({
    container: {
        width: '100%',
    },
    h1: {
        fontSize: 24,
        lineHeight: 30,
        fontFamily: Typography.fontFamily.black,
        marginTop: 16,
        marginBottom: 8,
        letterSpacing: -0.5,
        includeFontPadding: false,
    },
    h2: {
        fontSize: 20,
        lineHeight: 26,
        fontFamily: Typography.fontFamily.extrabold,
        marginTop: 12,
        marginBottom: 6,
        includeFontPadding: false,
    },
    h3: {
        fontSize: 18,
        lineHeight: 24,
        fontFamily: Typography.fontFamily.bold,
        marginTop: 10,
        marginBottom: 4,
        includeFontPadding: false,
    },
    paragraph: {
        fontSize: 16,
        lineHeight: 26,
        marginBottom: 4,
        includeFontPadding: false,
    },
    listItem: {
        flexDirection: 'row',
        alignItems: 'flex-start',
        marginBottom: 4,
        paddingLeft: 8,
    },
    checkbox: {
        width: 18,
        height: 18,
        borderWidth: 2,
        borderRadius: 4,
        marginRight: 10,
        marginTop: 4,
        justifyContent: 'center',
        alignItems: 'center',
    },
    checkboxChecked: {
        justifyContent: 'center',
        alignItems: 'center',
    },
    divider: {
        height: 1,
        width: '100%',
        marginVertical: 14,
        opacity: 0.6,
    },
    imageBlock: {
        marginVertical: 10,
    },
    imageCaption: {
        fontSize: 13,
        lineHeight: 18,
        fontFamily: Typography.fontFamily.italic,
        marginTop: 4,
        opacity: 0.75,
        includeFontPadding: false,
    },
    image: {
        width: '100%',
        borderRadius: 12,
        backgroundColor: 'rgba(128, 128, 128, 0.12)',
    },
    blockquote: {
        borderLeftWidth: 4,
        paddingLeft: 16,
        paddingVertical: 8,
        paddingRight: 8,
        marginVertical: 8,
        borderRadius: 4,
    },
    inlineCode: {
        fontFamily: Typography.fontFamily.mono,
        fontWeight: undefined,
        fontStyle: undefined,
        fontSize: 12,
    },
    codeBlock: {
        borderRadius: 8,
        paddingVertical: 8,
        paddingHorizontal: 10,
        marginVertical: 6,
    },
    codeBlockText: {
        fontFamily: Typography.fontFamily.mono,
        fontSize: 12,
        lineHeight: 18,
    },
});
