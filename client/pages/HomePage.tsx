import React from 'react';
import { PageLayout, Text } from 'ugly-app/client';

// Placeholder until the new reader's home page replaces it.
export default function HomePage(): React.ReactElement {
  return (
    <PageLayout>
      <Text data-id="home-placeholder">The new reader is being built.</Text>
    </PageLayout>
  );
}
