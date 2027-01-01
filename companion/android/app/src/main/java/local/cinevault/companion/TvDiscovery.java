package local.cinevault.companion;

import org.json.JSONObject;

import java.io.ByteArrayOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.net.DatagramPacket;
import java.net.DatagramSocket;
import java.net.HttpURLConnection;
import java.net.InetAddress;
import java.net.InterfaceAddress;
import java.net.NetworkInterface;
import java.net.SocketException;
import java.net.SocketTimeoutException;
import java.net.URL;
import java.nio.charset.StandardCharsets;
import java.util.ArrayList;
import java.util.Enumeration;
import java.util.LinkedHashMap;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.UUID;
import java.util.regex.Matcher;
import java.util.regex.Pattern;

final class TvDiscovery {
    static final int PORT = 47831;
    private static final int WINDOW_MS = 1700;
    private static final Pattern REPLY = Pattern.compile(
        "CINEVAULT_SERVER/1 ([a-f0-9]{24}) ([a-f0-9-]{36}) ([A-Za-z0-9 ._-]{1,48})");
    private static final Pattern ID = Pattern.compile("[a-f0-9-]{36}");

    static final class Pc {
        final String origin;
        final String id;
        final String name;

        Pc(String origin, String id, String name) {
            this.origin = origin;
            this.id = id;
            this.name = name;
        }
    }

    static List<Pc> find() throws IOException {
        String nonce = UUID.randomUUID().toString().replace("-", "").substring(0, 24);
        byte[] query = ("CINEVAULT_DISCOVER/1 " + nonce).getBytes(StandardCharsets.UTF_8);
        Set<InetAddress> targets = broadcastAddresses();
        Map<String, Pc> found = new LinkedHashMap<>();
        try (DatagramSocket socket = new DatagramSocket()) {
            socket.setBroadcast(true);
            long start = android.os.SystemClock.elapsedRealtime();
            send(socket, query, targets);
            boolean resent = false;
            while (found.size() < 16 && !Thread.currentThread().isInterrupted()) {
                long remaining = WINDOW_MS - (android.os.SystemClock.elapsedRealtime() - start);
                if (remaining <= 0) break;
                if (!resent && remaining <= WINDOW_MS - 500) {
                    send(socket, query, targets);
                    resent = true;
                }
                socket.setSoTimeout((int) Math.min(remaining, 250));
                byte[] buffer = new byte[133];
                DatagramPacket message = new DatagramPacket(buffer, buffer.length);
                try {
                    socket.receive(message);
                } catch (SocketTimeoutException timeout) {
                    continue;
                }
                String host = message.getAddress().getHostAddress();
                if (message.getPort() != PORT || message.getLength() > 132 || !privateAddress(host)) continue;
                Matcher reply = REPLY.matcher(new String(buffer, 0, message.getLength(), StandardCharsets.UTF_8));
                if (reply.matches() && reply.group(1).equals(nonce)) {
                    String origin = "http://" + host + ":" + PORT;
                    found.put(reply.group(2), new Pc(origin, reply.group(2), reply.group(3)));
                }
            }
        }
        return new ArrayList<>(found.values());
    }

    private static Set<InetAddress> broadcastAddresses() throws IOException {
        Set<InetAddress> targets = new LinkedHashSet<>();
        targets.add(InetAddress.getByName("255.255.255.255"));
        try {
            Enumeration<NetworkInterface> interfaces = NetworkInterface.getNetworkInterfaces();
            while (interfaces != null && interfaces.hasMoreElements()) {
                NetworkInterface network = interfaces.nextElement();
                if (!network.isUp() || network.isLoopback()) continue;
                for (InterfaceAddress address : network.getInterfaceAddresses()) {
                    InetAddress broadcast = address.getBroadcast();
                    if (broadcast != null && privateAddress(address.getAddress().getHostAddress())) targets.add(broadcast);
                }
            }
        } catch (SocketException | SecurityException restricted) {
            // A device can restrict interface enumeration and still allow the LAN broadcast.
        }
        return targets;
    }

    private static void send(DatagramSocket socket, byte[] request, Set<InetAddress> targets) throws IOException {
        IOException failure = null;
        boolean sent = false;
        for (InetAddress target : targets) {
            try {
                socket.send(new DatagramPacket(request, request.length, target, PORT));
                sent = true;
            } catch (IOException error) {
                failure = error;
            }
        }
        if (!sent && failure != null) throw failure;
    }

    static boolean privateAddress(String host) {
        if (host == null || !host.matches("(?:10\\.|192\\.168\\.|172\\.(?:1[6-9]|2[0-9]|3[01])\\.|169\\.254\\.)(?:[0-9]{1,3}\\.)*[0-9]{1,3}")) return false;
        String[] octets = host.split("\\.");
        if (octets.length != 4) return false;
        for (String octet : octets) {
            int value = Integer.parseInt(octet);
            if (value > 255 || !octet.equals(String.valueOf(value))) return false;
        }
        return true;
    }

    static Pc verify(String origin, String expectedId) {
        HttpURLConnection connection = null;
        try {
            connection = (HttpURLConnection) new URL(origin + "/discovery").openConnection(java.net.Proxy.NO_PROXY);
            connection.setConnectTimeout(700);
            connection.setReadTimeout(700);
            connection.setInstanceFollowRedirects(false);
            if (connection.getResponseCode() != 200) return null;
            byte[] buffer = new byte[256];
            try (InputStream stream = connection.getInputStream();
                 ByteArrayOutputStream body = new ByteArrayOutputStream()) {
                int count;
                while ((count = stream.read(buffer)) != -1) {
                    if (body.size() + count > 256) return null;
                    body.write(buffer, 0, count);
                }
                JSONObject info = new JSONObject(new String(body.toByteArray(), StandardCharsets.UTF_8));
                String id = info.getString("id");
                String name = info.getString("name");
                if (ID.matcher(id).matches() && (expectedId == null || expectedId.equals(id)) &&
                    name.matches("[A-Za-z0-9 ._-]{1,48}")) return new Pc(origin, id, name);
            }
        } catch (IOException | org.json.JSONException unavailable) {
            return null;
        } finally {
            if (connection != null) connection.disconnect();
        }
        return null;
    }

    private TvDiscovery() {}
}
