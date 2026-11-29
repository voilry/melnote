import { useEffect } from 'react';
import { AppState, Keyboard, Platform } from 'react-native';
import {
    useAnimatedReaction,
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
 * Tracks keyboard padding and toolbar visibility for rich-editor screens.
 *
 * Resets the keyboard inset whenever the keyboard is actually dismissed
 * (including while a native Modal or external picker Activity was in front),
 * preventing stale `keyboardHeightSV` values from leaving a keyboard-sized
 * empty gap on keyboards that do not auto-reopen on refocus.
 */
export function useKeyboardPadding({
    isEditing,
    bottomInset,
    imageSheetOpen,
    titleFocused = false,
}: UseKeyboardPaddingOptions) {
    const { height: keyboardHeightSV, progress: keyboardProgressSV } = useReanimatedKeyboardAnimation();
    const isKeyboardVisible = useKeyboardState((state) => state.isVisible);
    const kbForceClosedSV = useSharedValue(false);

    // Re-enable animated keyboard tracking as soon as a new keyboard-open
    // animation begins.
    useAnimatedReaction(
        () => keyboardHeightSV.value,
        (curr, prev) => {
            if (prev !== null && curr < prev - 1) {
                kbForceClosedSV.value = false;
            }
        }
    );

    useEffect(() => {
        const showSub = Keyboard.addListener('keyboardDidShow', () => {
            kbForceClosedSV.value = false;
        });
        const hideSub = Keyboard.addListener('keyboardDidHide', () => {
            kbForceClosedSV.value = true;
        });
        const appStateSub = AppState.addEventListener('change', (nextState) => {
            if (nextState === 'active' && !Keyboard.isVisible()) {
                kbForceClosedSV.value = true;
            }
        });
        return () => {
            showSub.remove();
            hideSub.remove();
            appStateSub.remove();
        };
    }, [kbForceClosedSV]);

    useEffect(() => {
        if (isKeyboardVisible) {
            kbForceClosedSV.value = false;
        } else if (!Keyboard.isVisible()) {
            kbForceClosedSV.value = true;
        }
    }, [isKeyboardVisible, kbForceClosedSV]);

    useEffect(() => {
        if (imageSheetOpen) return;
        if (!Keyboard.isVisible()) {
            kbForceClosedSV.value = true;
        }
        const timer = setTimeout(() => {
            if (!Keyboard.isVisible()) {
                kbForceClosedSV.value = true;
            }
        }, 180);
        return () => clearTimeout(timer);
    }, [imageSheetOpen, kbForceClosedSV]);

    const keyboardPadStyle = useAnimatedStyle(() => {
        const kbHeight = kbForceClosedSV.value ? 0 : -keyboardHeightSV.value;
        return {
            paddingBottom: isEditing ? Math.max(bottomInset, kbHeight) : bottomInset,
        };
    }, [isEditing, bottomInset]);

    const toolbarHeight = Platform.OS === 'android' ? 40 : 38;
    const toolbarFadeStyle = useAnimatedStyle(() => {
        const kbProgress = kbForceClosedSV.value ? 0 : keyboardProgressSV.value;
        const p = (imageSheetOpen && !titleFocused) ? 1 : (titleFocused ? 0 : kbProgress);
        return {
            height: p * toolbarHeight,
            opacity: p,
        };
    }, [imageSheetOpen, titleFocused, toolbarHeight]);

    return {
        isKeyboardVisible,
        keyboardPadStyle,
        toolbarFadeStyle,
    };
}
