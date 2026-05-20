import { BrowserRouter, Routes, Route } from 'react-router-dom';
import { useEffect } from 'react';
import Layout from './components/Layout';
import { InstanceProvider } from './context/InstanceContext';
import Dashboard from './pages/Dashboard';
import Integrations from './pages/Integrations';
import Simulator from './pages/Simulator';
import InstanceManager from './pages/InstanceManager';
import Conversations from './pages/Conversations';
import Leads from './pages/Leads';
import AllLeads from './pages/AllLeads';
import Analytics from './pages/Analytics';
import SmartTriggers from './pages/SmartTriggers';
import Channels from './pages/Channels';
import ClientProfile from './pages/ClientProfile';
import KnowledgeBase from './pages/KnowledgeBase';
import { getVapidPublicKey, subscribePush } from './api';

// Convert base64 URL-safe string to Uint8Array (required for VAPID)
function urlBase64ToUint8Array(base64String: string): Uint8Array {
    const padding = '='.repeat((4 - (base64String.length % 4)) % 4);
    const base64 = (base64String + padding).replace(/-/g, '+').replace(/_/g, '/');
    const rawData = window.atob(base64);
    return new Uint8Array([...rawData].map(char => char.charCodeAt(0)));
}

async function registerPushNotifications() {
    try {
        if (!('serviceWorker' in navigator) || !('PushManager' in window)) {
            console.info('[Push] Push notifications not supported in this browser');
            return;
        }

        // Register the service worker
        const registration = await navigator.serviceWorker.register('/sw.js', { scope: '/' });
        console.info('[Push] Service worker registered');

        // Request notification permission if not already granted
        if (Notification.permission === 'denied') {
            console.info('[Push] Notifications are denied by user');
            return;
        }

        if (Notification.permission !== 'granted') {
            const permission = await Notification.requestPermission();
            if (permission !== 'granted') {
                console.info('[Push] Notification permission not granted');
                return;
            }
        }

        // Get the VAPID public key from the server
        const vapidRes = await getVapidPublicKey();
        if (!vapidRes.success || !vapidRes.publicKey) {
            console.warn('[Push] Could not get VAPID public key from server');
            return;
        }

        const applicationServerKey = urlBase64ToUint8Array(vapidRes.publicKey).buffer as ArrayBuffer;

        // Subscribe to push manager
        let subscription = await registration.pushManager.getSubscription();
        if (!subscription) {
            subscription = await registration.pushManager.subscribe({
                userVisibleOnly: true,
                applicationServerKey,
            });
        }

        // Send subscription to our backend
        await subscribePush(subscription.toJSON() as PushSubscriptionJSON);
        console.info('[Push] ✅ Push subscription registered successfully');

    } catch (err) {
        console.warn('[Push] Could not register push notifications:', err);
    }
}

function PushInitializer() {
    useEffect(() => {
        // Delay slightly to not block initial render
        const timer = setTimeout(registerPushNotifications, 2000);
        return () => clearTimeout(timer);
    }, []);
    return null;
}

function App() {
    return (
        <InstanceProvider>
            <BrowserRouter>
                <PushInitializer />
                <Routes>
                    <Route path="/" element={<Layout />}>
                        <Route index element={<Dashboard />} />
                        <Route path="integrations" element={<Integrations />} />
                        <Route path="simulator" element={<Simulator />} />
                        <Route path="instances" element={<InstanceManager />} />
                        <Route path="conversations" element={<Conversations />} />
                        <Route path="leads" element={<Leads />} />
                        <Route path="all-leads" element={<AllLeads />} />
                        <Route path="analytics" element={<Analytics />} />
                        <Route path="triggers" element={<SmartTriggers />} />
                        <Route path="channels" element={<Channels />} />
                        <Route path="client/:chatId" element={<ClientProfile />} />
                        <Route path="knowledge-base" element={<KnowledgeBase />} />
                    </Route>
                </Routes>
            </BrowserRouter>
        </InstanceProvider>
    );
}

export default App;
