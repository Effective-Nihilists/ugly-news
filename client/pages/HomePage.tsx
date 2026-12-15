import React, { useEffect } from 'react';
import { PhonePager } from '../reader/PhonePager';
import { installTheme } from '../reader/theme';

// The reader. Phone first: the landing page and full-screen stories in one
// swipe pager (the computer layout comes later).
export default function HomePage(): React.ReactElement {
  useEffect(() => {
    installTheme();
  }, []);
  return <PhonePager />;
}
