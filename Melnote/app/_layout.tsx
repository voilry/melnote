import { DarkTheme, DefaultTheme, ThemeProvider, Theme } from 'expo-router/react-navigation';
import { useFonts } from 'expo-font';
import { Stack } from 'expo-router';
import * as SplashScreen from 'expo-splash-screen';
import * as Notifications from 'expo-notifications';
import { useEffect, useState, useMemo, useRef } from 'react';
import { useColorScheme, View, Platform, Text, TextInput, AppState, StyleSheet } from 'react-native';
import { NavigationBar } from 'expo-navigation-bar';
import { ScreenMotion } from '../components/ui/ScreenMotion';

// Prevent system font scaling from overriding the app's typography scale
if ((Text as any).defaultProps == null) {
  (Text as any).defaultProps = {};
}
(Text as any).defaultProps.allowFontScaling = false;
(Text as any).defaultProps.maxFontSizeMultiplier = 1;

if ((TextInput as any).defaultProps == null) {
  (TextInput as any).defaultProps = {};
}
(TextInput as any).defaultProps.allowFontScaling = false;
(TextInput as any).defaultProps.maxFontSizeMultiplier = 1;

Notifications.setNotificationHandler({
  handleNotification: async () => ({
    shouldShowAlert: true,
    shouldPlaySound: true,
    shouldSetBadge: false,
    shouldShowBanner: true,
    shouldShowList: true,
  }),
});
import { useMigrations } from 'drizzle-orm/expo-sqlite/migrator';
import { db } from '../db/index';
import migrations from '../drizzle/migrations';
import { PersonRepository } from '../db/repositories/PersonRepository';
import { Typography } from '../constants/Typography';
import { SettingsProvider, useSettings } from '../store/SettingsContext';
import { useAppTheme } from '../hooks/useAppTheme';
import { AppLock } from '../components/AppLock';
import { Toast } from '../components/ui/Toast';
import { OnboardingScreen } from '../components/onboarding/OnboardingScreen';
import { Figtree_400Regular } from '@expo-google-fonts/figtree/400Regular';
import { Figtree_400Regular_Italic } from '@expo-google-fonts/figtree/400Regular_Italic';
import { Figtree_500Medium } from '@expo-google-fonts/figtree/500Medium';
import { Figtree_600SemiBold } from '@expo-google-fonts/figtree/600SemiBold';
import { Figtree_700Bold } from '@expo-google-fonts/figtree/700Bold';
import { Figtree_700Bold_Italic } from '@expo-google-fonts/figtree/700Bold_Italic';
import { Figtree_800ExtraBold } from '@expo-google-fonts/figtree/800ExtraBold';
import { Figtree_900Black } from '@expo-google-fonts/figtree/900Black';
import { BricolageGrotesque_700Bold } from '@expo-google-fonts/bricolage-grotesque/700Bold';
import { BricolageGrotesque_800ExtraBold } from '@expo-google-fonts/bricolage-grotesque/800ExtraBold';
import { Fraunces_700Bold } from '@expo-google-fonts/fraunces/700Bold';
import { Fraunces_900Black } from '@expo-google-fonts/fraunces/900Black';
import { JetBrainsMono_400Regular } from '@expo-google-fonts/jetbrains-mono/400Regular';
import { GestureHandlerRootView } from 'react-native-gesture-handler';
import { KeyboardProvider } from 'react-native-keyboard-controller';
import { initErrorLog } from '../utils/errorLog';

// Install the on-device error log as early as possible, so startup failures
// are captured too. Safe to call more than once.
initErrorLog();

// Prevent the splash screen from auto-hiding before asset loading is complete.
SplashScreen.preventAutoHideAsync();

function RootLayoutContent() {
  const { settings, isLoading: settingsLoading, refreshKey, hasCompletedOnboarding } = useSettings();
  const { colors: appColors, isDark } = useAppTheme();
  
  // Track if we are fully ready to show the app
  const [isReady, setIsReady] = useState(false);

  const [loaded, fontError] = useFonts({
    'Figtree-Regular': Figtree_400Regular,
    'Figtree-Italic': Figtree_400Regular_Italic,
    'Figtree-Medium': Figtree_500Medium,
    'Figtree-SemiBold': Figtree_600SemiBold,
    'Figtree-Bold': Figtree_700Bold,
    'Figtree-BoldItalic': Figtree_700Bold_Italic,
    'Figtree-ExtraBold': Figtree_800ExtraBold,
    'Figtree-Black': Figtree_900Black,
    'Display-Bold': BricolageGrotesque_700Bold,
    'Display-ExtraBold': BricolageGrotesque_800ExtraBold,
    'Serif-Bold': Fraunces_700Bold,
    'Serif-Black': Fraunces_900Black,
    'Mono-Regular': JetBrainsMono_400Regular,
    'MingCute': require('../assets/fonts/MingCute.ttf'),
  });

  const { success: migrationSuccess, error: migrationError } = useMigrations(db, migrations);

  // Custom Navigation Themes to match our App Theme. They are memoised so a
  // re-render of this layout does not hand React Navigation a new theme
  // object and re-render every screen in the stack.
  const MyLightTheme = useMemo<Theme>(() => ({
    ...DefaultTheme,
    colors: {
      ...DefaultTheme.colors,
      primary: appColors.tint,
      background: appColors.background,
      card: appColors.card,
      text: appColors.text,
      border: appColors.border,
      notification: appColors.error,
    },
  }), [appColors]);

  const MyDarkTheme = useMemo<Theme>(() => ({
    ...DarkTheme,
    colors: {
      ...DarkTheme.colors,
      primary: appColors.tint,
      background: appColors.background,
      card: appColors.card,
      text: appColors.text,
      border: appColors.border,
      notification: appColors.error,
    },
  }), [appColors]);

  const isIgnorableMigrationError = useMemo(() => {
    if (!migrationError) return false;
    const msg = migrationError.message || String(migrationError);
    return msg.includes('location_home') || 
           msg.includes('duplicate column') || 
           msg.includes('already exists') || 
           msg.includes('nudge_type') || 
           msg.includes('custom_nudges_count') ||
           msg.includes('icon') ||
           msg.includes('color');
  }, [migrationError]);

  const hasMigrationFinished = migrationSuccess || isIgnorableMigrationError;

  const avatarMigrationStarted = useRef(false);

  useEffect(() => {
    // Avatars picked before they were persisted still point at the picker's
    // cache. Move them into the app's own storage once, so a picture can
    // never be purged out from under a person.
    if (!hasMigrationFinished || avatarMigrationStarted.current) return;
    avatarMigrationStarted.current = true;

    PersonRepository.migrateAvatars()
      .then((moved) => {
        if (moved > 0) console.log(`Moved ${moved} avatar(s) into app storage.`);
      })
      .catch((e) => console.warn('Avatar migration failed:', e));
  }, [hasMigrationFinished]);

  useEffect(() => {
    if (fontError) {
      console.error("Font loading error:", fontError);
    }
  }, [fontError]);

  useEffect(() => {
    if (migrationError && !isIgnorableMigrationError) {
      console.error("Migration error:", migrationError);
    }
  }, [migrationError, isIgnorableMigrationError]);

  useEffect(() => {
    if (Platform.OS === 'android') {
      const hideNavBar = async () => {
        try {
          // SDK 57 enforces edge-to-edge; the old `setBehaviorAsync`
          // ('overlay-swipe') mode no longer exists because it is now the
          // only behaviour.
          NavigationBar.setHidden(true);
        } catch (e) {
          // Ignore platform or permission errors
        }
      };
      hideNavBar();
      const subscription = AppState.addEventListener('change', (nextAppState) => {
        if (nextAppState === 'active') {
          hideNavBar();
        }
      });
      return () => subscription.remove();
    }
  }, []);

  const splashTimeout = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    async function prepare() {
      // Wait for everything: Fonts, Migrations, and Settings
      if ((loaded || fontError) && (hasMigrationFinished || (migrationError && !isIgnorableMigrationError)) && !settingsLoading) {
        // A small delay (50ms) ensures the view has actually painted the internal theme color
        if (splashTimeout.current) clearTimeout(splashTimeout.current);
        splashTimeout.current = setTimeout(async () => {
          await SplashScreen.hideAsync();
          setIsReady(true);
        }, 50);
      }
    }
    prepare();
    return () => {
      if (splashTimeout.current) clearTimeout(splashTimeout.current);
    };
  }, [loaded, fontError, hasMigrationFinished, migrationError, isIgnorableMigrationError, settingsLoading]);

  if (fontError || (migrationError && !isIgnorableMigrationError)) {
    return (
      <View style={{ flex: 1, justifyContent: 'center', alignItems: 'center', backgroundColor: appColors.background }}>
        <Text style={{ fontSize: 18, color: 'red', marginHorizontal: 20, textAlign: 'center', fontFamily: Typography.fontFamily.regular }}>
          {fontError ? 'Failed to load fonts.' : `Migration error: ${migrationError?.message}`}
        </Text>
      </View>
    );
  }

  // While loading OR before the hideAsync is finished, show a View with the static splash color
  if (!isReady) {
    return <View style={{ flex: 1, backgroundColor: '#c9803a' }} />;
  }

  return (
    <View style={{ flex: 1, backgroundColor: appColors.background }} key={refreshKey}>
      <ThemeProvider value={isDark ? MyDarkTheme : MyLightTheme}>
        <Stack
          screenLayout={({ route, navigation, children }) => (
            <ScreenMotion
              navigation={navigation}
              isTabRoot={route.name === '(tabs)'}
              enabled={Platform.OS === 'android'}
            >
              {children}
            </ScreenMotion>
          )}
          screenOptions={{
            headerShown: false,
            headerStyle: {
              backgroundColor: appColors.background,
            },
            headerTintColor: appColors.text,
            headerShadowVisible: false,
            contentStyle: {
              backgroundColor: appColors.background,
            },
            // Android uses ScreenMotion in JS; iOS keeps native push/fade
            animation: Platform.OS === 'android' ? 'none' : 'fade_from_bottom',
          }}
        >
          <Stack.Screen name="(tabs)" options={{ headerShown: false, animation: 'none' }} />
          <Stack.Screen name="index" options={{ headerShown: false }} />
          <Stack.Screen name="journal/[id]" options={{ headerShown: false }} />
          <Stack.Screen name="person/[id]" options={{ headerShown: false }} />
          <Stack.Screen name="person/[id]/locations" options={{ headerShown: false }} />
          <Stack.Screen name="person/[id]/relations" options={{ headerShown: false }} />
          <Stack.Screen name="settings" options={{ title: 'Settings', headerShown: false }} />
          <Stack.Screen name="settings/appearance" options={{ title: 'Appearance', headerShown: false }} />
          <Stack.Screen name="onboarding" options={{ headerShown: false, animation: Platform.OS === 'android' ? 'none' : 'fade' }} />
          <Stack.Screen
            name="editor"
            options={
              Platform.OS === 'ios'
                ? {
                    headerShown: false,
                    presentation: 'modal',
                    animation: 'slide_from_bottom',
                    sheetGrabberVisible: true,
                  }
                : {
                    // Android: a normal screen, so it uses the app's pop
                    // animation instead of sliding up from the bottom.
                    headerShown: false,
                    presentation: 'card',
                    animation: 'none',
                  }
            }
          />
        </Stack>
      </ThemeProvider>
      {/* First-run tour. Only mounts once hydration has resolved and the persisted
          completion marker is explicitly false, so a default or stale value can
          never flash the tour during startup. */}
      {!settingsLoading && hasCompletedOnboarding === false && (
        <View
          style={[
            StyleSheet.absoluteFill,
            { backgroundColor: appColors.background, zIndex: 100 },
          ]}
        >
          <OnboardingScreen />
        </View>
      )}
    </View>
  );
}

export default function RootLayout() {
  return (
    <GestureHandlerRootView style={{ flex: 1 }}>
      <KeyboardProvider>
        <SettingsProvider>
          <RootLayoutContent />
          <AppLock />
          <Toast />
        </SettingsProvider>
      </KeyboardProvider>
    </GestureHandlerRootView>
  );
}
