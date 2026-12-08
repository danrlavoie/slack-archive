import { BrowserRouter, Routes, Route, Navigate } from 'react-router-dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { WorkspaceLayout } from './components/WorkspaceLayout';
import { ChannelView } from './components/ChannelView';
import { ThreadView } from './components/ThreadView';
import { SearchResults } from './components/SearchResults';
import { WelcomePage } from './components/WelcomePage';
import './styles/main.scss';

// Archive data only changes when the archiver runs (daily), so the
// default refetch-on-every-mount/focus behavior just re-downloads
// megabytes of channels/users on every navigation for nothing.
const queryClient = new QueryClient({
  defaultOptions: {
    queries: {
      staleTime: 5 * 60 * 1000,
      retry: 1,
    },
  },
});

function App() {
  return (
    <QueryClientProvider client={queryClient}>
      <BrowserRouter>
        <div id="index">
          <Routes>
            <Route path="/" element={<Navigate to="/ws/default/" replace />} />
            <Route path="/ws/:workspaceId" element={<WorkspaceLayout />}>
              <Route index element={<WelcomePage />} />
              <Route path="c/:channelId" element={<ChannelView />} />
              <Route path="c/:channelId/m/:messageTs" element={<ChannelView />} />
              <Route path="c/:channelId/t/:threadTs" element={<ThreadView />} />
              <Route path="c/:channelId/t/:threadTs/m/:messageTs" element={<ThreadView />} />
              <Route path="search" element={<SearchResults />} />
            </Route>
          </Routes>
        </div>
      </BrowserRouter>
    </QueryClientProvider>
  );
}

export default App;
