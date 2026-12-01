import { File } from 'expo-file-system';
import { Platform } from 'react-native';

// SDK 58 uses Expo's fetch: native multipart parts must contain file bytes,
// not the legacy React Native { uri, name, type } descriptor.
export async function appendRecording(form: FormData, uri: string, name = 'reply') {
  if (Platform.OS === 'web') {
    const response = await fetch(uri);
    const blob = await response.blob();
    const extension = blob.type.includes('mp4') ? 'm4a' : blob.type.includes('wav') ? 'wav' : 'webm';
    form.append('audio', blob, `${name}.${extension}`);
  } else {
    form.append('audio', new File(uri));
  }
}
