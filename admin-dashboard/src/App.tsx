import React from 'react';
import { BrowserRouter, Routes, Route, Navigate } from 'react-router-dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { AppShell } from '@/components/layout/AppShell';
import { ComputersPage } from '@/pages/ComputersPage';
import { StudentsPage } from '@/pages/StudentsPage';
import { PermissionsPage } from '@/pages/PermissionsPage';
import { HistoryPage } from '@/pages/HistoryPage';
import { SettingsPage } from '@/pages/SettingsPage';
import { AdminManagementPage } from '@/pages/AdminManagementPage';
import { ServerMigrationPage } from '@/pages/ServerMigrationPage';
import { SoftwareUpdatesPage } from '@/pages/SoftwareUpdatesPage';
import { MonitoringPage } from '@/pages/MonitoringPage';
import { SoftwareDeploymentPage } from '@/pages/SoftwareDeploymentPage';
import { ClassroomControlsPage } from '@/pages/ClassroomControlsPage';
import { FileSharePage } from '@/pages/FileSharePage';

const queryClient = new QueryClient({
  defaultOptions: {
    queries: {
      staleTime: 30_000,
      refetchOnWindowFocus: false,
    },
  },
});

export function App() {
  return (
    <QueryClientProvider client={queryClient}>
      <BrowserRouter>
        <Routes>
          <Route element={<AppShell />}>
            <Route index element={<Navigate to="/computers" replace />} />
            <Route path="login" element={<Navigate to="/computers" replace />} />
            <Route path="computers" element={<ComputersPage />} />
            <Route path="students" element={<StudentsPage />} />
            <Route path="permissions" element={<PermissionsPage />} />
            <Route path="history" element={<HistoryPage />} />
            <Route path="settings" element={<SettingsPage />} />
            <Route path="admin-management" element={<AdminManagementPage />} />
            <Route path="server-migration" element={<ServerMigrationPage />} />
            <Route path="server-management" element={<ServerMigrationPage />} />
            <Route path="updates" element={<SoftwareUpdatesPage />} />
            <Route path="monitoring" element={<MonitoringPage />} />
            <Route path="controls" element={<ClassroomControlsPage />} />
            <Route path="files" element={<FileSharePage />} />
            <Route path="deployments" element={<SoftwareDeploymentPage />} />
            <Route path="*" element={<Navigate to="/computers" replace />} />
          </Route>
        </Routes>
      </BrowserRouter>
    </QueryClientProvider>
  );
}

export default App;
