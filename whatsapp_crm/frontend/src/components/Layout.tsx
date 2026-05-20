import { Outlet } from 'react-router-dom';
import Sidebar from './Sidebar';

export default function Layout() {
    return (
        <div className="flex h-screen overflow-hidden bg-neu-base">
            <Sidebar />
            <main className="flex-1 overflow-auto p-6 bg-neu-base">
                <Outlet />
            </main>
        </div>
    );
}
