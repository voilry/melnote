import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { AppState, Keyboard, Platform, type KeyboardEvent } from 'react-native';
import {
    useAnimatedStyle,
    useSharedValue,
} from 'react-native-reanimated';
import {
    useKeyboardState,
    useReanimatedKeyboardAnimation,
} from 'react-native-keyboard-controller';

interface UseKeyboardPaddingOptions {
    isEditing: boolean;
    bottomInset: number;
    imageSheetOpen: boolean;
    titleFocused?: boolean;
}

/**
 * Tracks keyboard padding and toolbar animation for rich-editor screens.
 *
 * `keyboardPadStyle` uses plain React state (`paddingBottom`) rather than an
 * animated Reanimated layout style so Yoga's shadow tree never retains a stale
 * keyboard padding after a modal or external activity dismisses the IME.
 *
 * `toolbarFadeStyle` animates only `opacity` and `transform` (`translateY`) on
 * the UI thread, preserving the smooth slide-with-keyboard animation without
 * triggering layout passes.
 */
export function useKeyboardPadding({
    isEditing,
    bottomInset,
    imageSheetOpen,
    titleFocused = false,
}: UseKeyboardPaddingOptions) {
    const { height: keyboardHeightSV, progress: keyboardProgressSV } = useReanimatedKeyboardAnimation();
    const isKeyboardVisible = useKeyboardState((state) => state.isVisible);
    const kbForceClosedSV = useSharedValue(!Keyboard.isVisible());
    const [kbPad, setKbPad] = useState(() => 0);
    const kbPadRef = useRef(0);

    const setPad = useCallback((next: number) => {
        const clamped = Math.max(0, Math.round(next));
        if (kbPadRef.current !== clamped) {
            kbPadRef.current = clamped;
            setKbPad(clamped);
        }
    }, []);

    useEffect(() => {
        const onShow = (e?: KeyboardEvent) => {
            kbForceClosedSV.value = false;
            const h = e?.endCoordinates?.height ?? 0;
            if (h > 0) setPad(h);
        };
        const onHide = () => {
            kbForceClosedSV.value = true;
            setPad(0);
        };

        const willShowSub = Platform.OS === 'ios' ? Keyboard.addListener('keyboardWillShow', onShow) : null;
        const didShowSub = Keyboard.addListener('keyboardDidShow', (e) => {
            if (Platform.OS === 'android' && !Keyboard.isVisible()) return;
            onShow(e);
        });
        const willHideSub = Platform.OS === 'ios' ? Keyboard.addListener('keyboardWillHide', onHide) : null;
        const didHideSub = Keyboard.addListener('keyboardDidHide', onHide);
        const appStateSub = AppState.addEventListener('change', (nextState) => {
            if (nextState === 'active' && !Keyboard.isVisible()) {
                onHide();
            }
        });

        return () => {
            willShowSub?.remove();
            didShowSub.remove();
            willHideSub?.remove();
            didHideSub.remove();
            appStateSub.remove();
        };
    }, [kbForceClosedSV, setPad]);

    useEffect(() => {
        if (isKeyboardVisible && Keyboard.isVisible()) {
            kbForceClosedSV.value = false;
        } else if (!Keyboard.isVisible()) {
            kbForceClosedSV.value = true;
            setPad(0);
        }
    }, [isKeyboardVisible, kbForceClosedSV, setPad]);

    useEffect(() => {
        if (imageSheetOpen) return;
        const syncAfterSheet = () => {
            if (!Keyboard.isVisible()) {
                kbForceClosedSV.value = true;
                setPad(0);
            }
        };
        syncAfterSheet();
        const timer = setTimeout(syncAfterSheet, 180);
        return () => clearTimeout(timer);
    }, [imageSheetOpen, kbForceClosedSV, setPad]);

    const toolbarHeight = Platform.OS === 'android' ? 40 : 38;

    const keyboardPadStyle = useMemo(() => ({
        paddingBottom: isEditing
            ? Math.max(bottomInset, kbPad > 0 ? kbPad + toolbarHeight : 0)
            : bottomInset,
    }), [isEditing, bottomInset, kbPad, toolbarHeight]);

    const toolbarFadeStyle = useAnimatedStyle(() => {
        const kbOpen = !kbForceClosedSV.value;
        const kbProgress = kbOpen ? keyboardProgressSV.value : 0;
        const kbHeight = kbOpen ? Math.max(0, -keyboardHeightSV.value) : 0;
        const p = (imageSheetOpen && !titleFocused) ? 1 : (titleFocused ? 0 : kbProgress);
        const offset = Math.max(bottomInset, kbHeight);
        return {
            opacity: p,
            transform: [{ translateY: -offset + (1 - p) * toolbarHeight }],
        };
    }, [imageSheetOpen, titleFocused, bottomInset, toolbarHeight]);

    return {
        isKeyboardVisible,
        keyboardPadStyle,
        toolbarFadeStyle,
    };
}
