import ClerkKit
import ClerkKitUI
import StoreKit
import SwiftUI

struct AccountView: View {
    @Environment(Clerk.self) private var clerk
    @EnvironmentObject private var appState: AppState
    @State private var isAuthPresented = false
    @State private var isProfilePresented = false
    @State private var isDeleteConfirmationPresented = false
    @State private var isDeletingAccount = false
    @State private var authError: String?

    @AppStorage("nativeTemperatureUnit") private var temperatureUnit = "celsius"
    @AppStorage("nativeDefaultStationTab") private var defaultStationTab = "water"
    @AppStorage("nativeAppearance") private var appearance = NativeAppearance.system.rawValue

    private var preferenceSummary: String {
        let theme = (NativeAppearance(rawValue: appearance) ?? .system).label
        let unit = temperatureUnit == "fahrenheit" ? "°F" : "°C"
        return "\(theme) theme, \(unit), \(StationDataTab(setting: defaultStationTab).title) first"
    }

    var body: some View {
        List {
            Section {
                if let user = clerk.user {
                    HStack(spacing: 14) {
                        Text(initials(of: user))
                            .font(.display(18))
                            .foregroundStyle(.white)
                            .frame(width: 54, height: 54)
                            .background(Theme.petrol, in: Circle())
                            .accessibilityHidden(true)
                        VStack(alignment: .leading, spacing: 4) {
                            if let name = [user.firstName, user.lastName].compactMap({ $0 }).joined(separator: " ").nilIfEmpty {
                                Text(name).font(.display(18)).foregroundStyle(Theme.ink)
                            }
                            Text(user.primaryEmailAddress?.emailAddress ?? "Email unavailable")
                                .font(.subheadline)
                                .foregroundStyle(Theme.ink2)
                                .textSelection(.enabled)
                            Button("Manage account") { isProfilePresented = true }
                                .font(.subheadline.weight(.semibold))
                                .buttonStyle(.borderless)
                                .frame(minHeight: 44)
                        }
                    }
                    .multilineTextAlignment(.leading)
                    .padding(.vertical, 8)
                } else {
                    VStack(alignment: .leading, spacing: 12) {
                        Image(systemName: "water.waves")
                            .font(.system(size: 30, weight: .bold))
                            .foregroundStyle(Theme.accent)
                            .accessibilityHidden(true)
                        Text("Your WaterWays account")
                            .font(.display(21))
                            .foregroundStyle(Theme.ink)
                        Text("Sign in to sync your preferences and manage your membership.")
                            .foregroundStyle(Theme.ink2)
                            .lineSpacing(2)
                        Button("Sign in or create an account") { isAuthPresented = true }
                            .buttonStyle(RiverActionStyle())
                            .padding(.top, 4)
                    }
                    .padding(.vertical, 10)
                }
            }
            .listRowBackground(Theme.surface)
            Section {
                NavigationLink { PreferencesView() } label: {
                    accountRow("Preferences", symbol: "slider.horizontal.3", detail: preferenceSummary)
                }
                if clerk.user != nil {
                    NavigationLink { MembershipView() } label: {
                        accountRow("Membership", symbol: "crown", detail: appState.membershipSummary)
                    }
                }
                NavigationLink { AboutView() } label: {
                    accountRow("About WaterWays", symbol: "info.circle", detail: "Data sources, privacy and version")
                }
            }
            .listRowBackground(Theme.surface)
            Section {
                if clerk.user != nil {
                    Button("Sign out", role: .destructive) {
                        Task {
                            do {
                                try await clerk.auth.signOut()
                                authError = nil
                            } catch {
                                authError = error.localizedDescription
                            }
                        }
                    }
                }
                if let authError {
                    Text(authError).font(.footnote).foregroundStyle(Theme.alertRed)
                }
            }
            .listRowBackground(Theme.surface)
            if clerk.user != nil {
                Section {
                    Button(role: .destructive) {
                        isDeleteConfirmationPresented = true
                    } label: {
                        if isDeletingAccount {
                            ProgressView()
                        } else {
                            Text("Delete account")
                        }
                    }
                    .disabled(isDeletingAccount)
                } footer: {
                    Text("Permanently deletes your WaterWays account, saved rivers and stations.")
                }
                .listRowBackground(Theme.surface)
            }
        }
        .themedList()
        .navigationTitle("Account")
        .sheet(isPresented: $isAuthPresented) {
            AuthView()
        }
        .sheet(isPresented: $isProfilePresented) {
            UserProfileView()
        }
        .confirmationDialog(
            "Delete your account?",
            isPresented: $isDeleteConfirmationPresented,
            titleVisibility: .visible
        ) {
            Button("Delete account", role: .destructive) {
                Task { await deleteAccount() }
            }
            Button("Keep account", role: .cancel) {}
        } message: {
            Text(deletionWarning)
        }
        .refreshable {
            guard clerk.user != nil else { return }
            do {
                try await appState.syncAccountData(clerk: clerk)
                authError = nil
            } catch {
                authError = error.localizedDescription
            }
        }
    }

    private func accountRow(_ title: String, symbol: String, detail: String) -> some View {
        HStack(spacing: 14) {
            Image(systemName: symbol)
                .font(.title3.weight(.medium))
                .foregroundStyle(Theme.accent)
                .frame(width: 26)
                .accessibilityHidden(true)
            VStack(alignment: .leading, spacing: 4) {
                Text(title).font(.headline).foregroundStyle(Theme.ink)
                Text(detail).font(.subheadline).foregroundStyle(Theme.ink2)
            }
        }
        .padding(.vertical, 6)
    }

    private func initials(of user: User) -> String {
        let letters = [user.firstName, user.lastName].compactMap { $0?.first.map(String.init) }.joined()
        return (letters.isEmpty ? user.primaryEmailAddress?.emailAddress.first.map(String.init) ?? "?" : letters).uppercased()
    }

    private var deletionWarning: String {
        let base = "This can’t be undone."
        guard appState.isPremiumSubscriber else { return base }
        if appState.subscriptionSource == "apple" {
            // Apple bills the Apple ID, so deleting the account can't stop renewals.
            return base + " Your Apple subscription keeps renewing until you cancel it in Settings › Apple Account › Subscriptions."
        }
        if appState.subscriptionSource == "lifetime" {
            return base + " Your lifetime membership will be lost."
        }
        return base + " Your membership will be cancelled."
    }

    private func deleteAccount() async {
        isDeletingAccount = true
        defer { isDeletingAccount = false }
        do {
            // The server's Clerk webhook cancels Stripe billing and removes saved data.
            try await clerk.user?.delete()
            authError = nil
        } catch {
            authError = "Couldn’t delete your account. \(error.localizedDescription)"
        }
    }
}

struct PreferencesView: View {
    @Environment(Clerk.self) private var clerk
    @AppStorage("nativeTemperatureUnit") private var temperatureUnit = "celsius"
    @AppStorage("nativeDefaultStationTab") private var defaultStationTab = "water"
    @AppStorage("nativeAppearance") private var appearance = NativeAppearance.system.rawValue
    #if DEBUG
    @AppStorage(APIClient.localServerKey) private var useLocalServer = false
    #endif
    @State private var hasLoadedServerSettings = false
    @State private var settingsError: String?
    @State private var serverSettings = SavedUserSettings.defaults

    private var temperatureBinding: Binding<String> {
        Binding(
            get: { temperatureUnit },
            set: { value in
                temperatureUnit = value
                saveSettingsIfSignedIn()
            }
        )
    }

    private var defaultTabBinding: Binding<String> {
        Binding(
            get: { StationDataTab(setting: defaultStationTab).rawValue },
            set: { value in
                defaultStationTab = value
                saveSettingsIfSignedIn()
            }
        )
    }

    var body: some View {
        Form {
            Section {
                Picker("Appearance", selection: $appearance) {
                    ForEach(NativeAppearance.allCases, id: \.rawValue) { option in
                        Text(option.label).tag(option.rawValue)
                    }
                }
                .pickerStyle(.segmented)
                .padding(.vertical, 6)
            } header: {
                Text("Appearance")
            } footer: {
                Text("Applies only to this device.")
            }
            .listRowBackground(Theme.surface)
            Section("Temperature") {
                Picker("Temperature", selection: temperatureBinding) {
                    Text("Celsius (°C)").tag("celsius")
                    Text("Fahrenheit (°F)").tag("fahrenheit")
                }
                .pickerStyle(.segmented)
                .padding(.vertical, 6)
            }
            .listRowBackground(Theme.surface)
            Section("Open stations on") {
                ForEach(StationDataTab.allCases) { tab in
                    let isSelected = defaultTabBinding.wrappedValue == tab.rawValue
                    Button {
                        defaultTabBinding.wrappedValue = tab.rawValue
                    } label: {
                        HStack {
                            Label(tab.title, systemImage: stationSymbol(tab))
                                .foregroundStyle(Theme.ink)
                            Spacer()
                            if isSelected {
                                Image(systemName: "checkmark").font(.headline).foregroundStyle(Theme.accent)
                            }
                        }
                        .frame(minHeight: 36)
                        .contentShape(Rectangle())
                    }
                    .accessibilityAddTraits(isSelected ? .isSelected : [])
                }
            }
            .listRowBackground(Theme.surface)
            if let settingsError {
                Section {
                    Text(settingsError).font(.footnote).foregroundStyle(Theme.alertRed)
                }
                .listRowBackground(Theme.surface)
            }
            #if DEBUG
            Section {
                Toggle("Use local server", isOn: $useLocalServer)
            } header: {
                Text("Developer")
            } footer: {
                Text("Debug builds only. Sends requests to \(APIClient.localServerURL.absoluteString). Pull to refresh or reopen screens after switching.")
            }
            .listRowBackground(Theme.surface)
            #endif
        }
        .themedList()
        .textCase(nil)
        .navigationTitle("Preferences")
        .task(id: clerk.user?.id) {
            await loadSettings()
        }
    }

    private func stationSymbol(_ tab: StationDataTab) -> String {
        switch tab {
        case .water: "water.waves"
        case .weather: "cloud.sun"
        case .history: "clock.arrow.circlepath"
        case .map: "map"
        }
    }

    @MainActor
    private func loadSettings() async {
        hasLoadedServerSettings = false
        guard let userID = clerk.user?.id,
              let token = try? await clerk.auth.getToken() else {
            return
        }

        do {
            if let settings = try await APIClient.userSettings(userID: userID, token: token) {
                serverSettings = settings
                temperatureUnit = settings.temperatureUnit
                defaultStationTab = StationDataTab(setting: settings.defaultTab).rawValue
            } else {
                serverSettings = .defaults
            }
            hasLoadedServerSettings = true
        } catch APIError.server(statusCode: 404) {
            serverSettings = .defaults
            hasLoadedServerSettings = true
        } catch {
            settingsError = "Couldn’t load your saved preferences. Local preferences are still available."
            hasLoadedServerSettings = false
        }
    }

    private func saveSettingsIfSignedIn() {
        guard hasLoadedServerSettings, let userID = clerk.user?.id else { return }
        settingsError = nil
        var settings = serverSettings
        settings.temperatureUnit = temperatureUnit
        settings.defaultTab = defaultStationTab
        serverSettings = settings
        Task {
            do {
                guard let token = try await clerk.auth.getToken() else { return }
                try await APIClient.saveUserSettings(userID: userID, settings: settings, token: token)
            } catch {
                settingsError = "Saved on this device, but couldn’t sync your preferences."
            }
        }
    }
}

struct MembershipView: View {
    @Environment(Clerk.self) private var clerk
    @EnvironmentObject private var appState: AppState
    @State private var statusError: String?
    @State private var isUpdatingSubscription = false
    @State private var isCancelConfirmationPresented = false
    @State private var isManagingAppleSubscription = false
    @State private var selectedProductID = NativeSubscriptionProducts.annual

    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 18) {
                if !NativeSubscriptionProducts.purchasesEnabled || appState.isPremiumSubscriber || appState.isCheckingSubscription || appState.subscriptionPlan == nil {
                    currentMembership
                }
                if !NativeSubscriptionProducts.purchasesEnabled {
                    if !appState.isPremiumSubscriber && appState.subscriptionPlan != nil {
                        VStack(alignment: .leading, spacing: 10) {
                            Text("Access during testing").font(.display(18)).foregroundStyle(Theme.ink)
                            Text("Purchases are off during testing. We activate lifetime access manually. Once your account is approved, check again here.")
                                .foregroundStyle(Theme.ink2)
                            Button("Check membership") { Task { await refreshStatus() } }
                                .buttonStyle(RiverActionStyle())
                                .disabled(appState.isCheckingSubscription)
                        }
                    }
                } else if appState.isPremiumSubscriber {
                    if appState.subscriptionSource == "apple" {
                        appleMembershipActions
                    } else if appState.subscriptionPlan?.lowercased() != "lifetime" {
                        paidMembershipActions
                    }
                } else if !appState.isCheckingSubscription,
                          appState.subscriptionPlan?.lowercased() != "lifetime" {
                    premiumOffer
                }
            }
            .padding(16)
            .frame(maxWidth: 600)
        }
        .background(Theme.bg)
        .navigationTitle("Membership")
        .navigationBarTitleDisplayMode(.inline)
        .task {
            appState.startStoreKitTransactionListener(clerk: clerk)
            await appState.loadAppleProducts()
            await refreshStatus()
        }
        .refreshable { await refreshStatus() }
        .manageSubscriptionsSheet(isPresented: $isManagingAppleSubscription)
        .onChange(of: isManagingAppleSubscription) {
            // Pick up a cancellation or plan change as soon as the sheet closes.
            if !isManagingAppleSubscription { Task { await refreshStatus() } }
        }
        .confirmationDialog(
            "Cancel membership?",
            isPresented: $isCancelConfirmationPresented,
            titleVisibility: .visible
        ) {
            Button("Cancel at period end", role: .destructive) {
                Task { await cancelMembership() }
            }
            Button("Keep membership", role: .cancel) {}
        } message: {
            Text("Your premium access will remain active until the end of the current billing period.")
        }
        .alert("Membership", isPresented: Binding(
            get: { statusError != nil },
            set: { if !$0 { statusError = nil } }
        )) {
            Button("OK", role: .cancel) { statusError = nil }
        } message: {
            Text(statusError ?? "Please try again.")
        }
    }

    /// Website (Stripe) memberships can be cancelled here. App Store rules (guideline 3.1.1) don't allow pointing
    /// to another way to pay, so the billing portal, plan changes and undoing a cancellation stay on the website.
    private var paidMembershipActions: some View {
        VStack(alignment: .leading, spacing: 12) {
            if appState.subscriptionCancelAtPeriodEnd {
                Text(cancelledMessage)
                    .font(.footnote)
                    .foregroundStyle(.secondary)
            } else {
                Button(role: .destructive) {
                    isCancelConfirmationPresented = true
                } label: {
                    if isUpdatingSubscription { ProgressView() } else { Text("Cancel membership") }
                }
                .disabled(isUpdatingSubscription)
            }
            Text("This membership was set up on the WaterWays website, so it isn’t listed in your Apple subscriptions.")
                .font(.footnote)
                .foregroundStyle(.secondary)
        }
        .frame(maxWidth: .infinity, alignment: .leading)
    }

    /// The design's Premium sheet: what Premium adds, the two App Store plans, and the required legal text.
    private var premiumOffer: some View {
        VStack(alignment: .leading, spacing: 16) {
            Image(systemName: "crown")
                .font(.system(size: 26, weight: .medium))
                .foregroundStyle(Theme.accent)
                .frame(width: 58, height: 58)
                .background(Theme.accentSoft, in: RoundedRectangle(cornerRadius: 18))
                .accessibilityHidden(true)
            Text("WaterWays Premium")
                .font(.display(28, relativeTo: .title1))
                .foregroundStyle(Theme.ink)
            VStack(alignment: .leading, spacing: 10) {
                feature("Archived levels and flows", symbol: "clock.arrow.circlepath")
                feature("Typical-year comparisons", symbol: "chart.xyaxis.line")
                feature("Saved rivers and stations", symbol: "heart")
            }
            if appState.subscriptionPlan == nil {
                Text("Your current membership status couldn’t be checked.")
                    .font(.footnote)
                    .foregroundStyle(Theme.ink2)
            }
            if appState.appleProducts.isEmpty {
                Text(appState.applePurchaseMessage ?? "Subscriptions aren’t available right now. Please try again later.")
                    .font(.footnote)
                    .foregroundStyle(Theme.ink2)
            } else {
                VStack(spacing: 10) {
                    ForEach(sortedProducts, id: \.id) { product in planOption(product) }
                }
                Button {
                    guard let product = selectedProduct else { return }
                    Task { await appState.purchaseAppleSubscription(product, clerk: clerk) }
                } label: {
                    Group {
                        if appState.isPurchasingAppleSubscription {
                            ProgressView().tint(Theme.accentInk)
                        } else {
                            Text("Subscribe")
                        }
                    }
                }
                .buttonStyle(RiverActionStyle())
                .disabled(appState.isPurchasingAppleSubscription || selectedProduct == nil)
            }
            if !appState.appleProducts.isEmpty, let applePurchaseMessage = appState.applePurchaseMessage {
                Text(applePurchaseMessage).font(.footnote).foregroundStyle(Theme.ink2)
            }
            VStack(spacing: 8) {
                Button("Restore purchases") {
                    Task { await appState.restoreApplePurchases(clerk: clerk) }
                }
                .font(.subheadline.weight(.semibold))
                .frame(minHeight: 44)
                .tint(Theme.accent)
                .disabled(appState.isPurchasingAppleSubscription)
                if !appState.appleProducts.isEmpty {
                    Text("Renews automatically unless cancelled at least 24 hours before the end of the current period. Manage or cancel anytime in your Apple account settings.")
                }
                HStack(spacing: 16) {
                    Link("Terms of Use", destination: NativeSubscriptionProducts.termsOfUseURL)
                    Link("Privacy Policy", destination: NativeSubscriptionProducts.privacyPolicyURL)
                }
                .tint(Theme.accent)
            }
            .font(.footnote)
            .foregroundStyle(Theme.ink2)
            .multilineTextAlignment(.center)
            .frame(maxWidth: .infinity)
        }
    }

    private func feature(_ title: String, symbol: String) -> some View {
        Label {
            Text(title).font(.system(size: 15)).foregroundStyle(Theme.ink)
        } icon: {
            Image(systemName: symbol).font(.system(size: 15, weight: .semibold)).foregroundStyle(Theme.accent)
        }
    }

    /// Annual first, as in the design.
    private var sortedProducts: [Product] {
        appState.appleProducts.sorted { first, _ in first.id == NativeSubscriptionProducts.annual }
    }

    private var selectedProduct: Product? {
        appState.appleProducts.first { $0.id == selectedProductID } ?? sortedProducts.first
    }

    private var monthlyProduct: Product? {
        appState.appleProducts.first { $0.id == NativeSubscriptionProducts.monthly }
    }

    private func planOption(_ product: Product) -> some View {
        let selected = product.id == selectedProduct?.id
        let annual = product.id == NativeSubscriptionProducts.annual
        return Button {
            selectedProductID = product.id
        } label: {
            HStack(spacing: 12) {
                Circle()
                    .strokeBorder(selected ? Theme.accent : Theme.line, lineWidth: 2)
                    .background(Circle().fill(selected ? Theme.accent : .clear))
                    .overlay(Circle().fill(Theme.accentInk).frame(width: 8, height: 8).opacity(selected ? 1 : 0))
                    .frame(width: 22, height: 22)
                VStack(alignment: .leading, spacing: 2) {
                    Text("\(product.displayPrice) \(annual ? "a year" : "a month")")
                        .font(.system(size: 16, weight: .semibold))
                        .foregroundStyle(Theme.ink)
                    if annual {
                        Text("\((product.price / 12).formatted(product.priceFormatStyle)) a month")
                            .font(.system(size: 13))
                            .foregroundStyle(Theme.ink2)
                    }
                }
                .frame(maxWidth: .infinity, alignment: .leading)
                if annual, let monthly = monthlyProduct, monthly.price > 0 {
                    let saving = Int((1 - NSDecimalNumber(decimal: product.price / (monthly.price * 12)).doubleValue) * 100)
                    if saving > 0 {
                        Text("Save \(saving)%")
                            .font(.system(size: 11.5, weight: .bold))
                            .foregroundStyle(Theme.accentInk)
                            .padding(.horizontal, 8)
                            .frame(height: 22)
                            .background(Theme.accent, in: RoundedRectangle(cornerRadius: 6))
                    }
                }
            }
            .padding(.horizontal, 16)
            .padding(.vertical, 14)
            .background(selected ? Theme.accentSoft.opacity(0.5) : Theme.surface, in: RoundedRectangle(cornerRadius: 16))
            .overlay(RoundedRectangle(cornerRadius: 16).strokeBorder(selected ? Theme.accent : Theme.line, lineWidth: selected ? 2 : 1.5))
        }
        .buttonStyle(.plain)
        .accessibilityAddTraits(selected ? .isSelected : [])
    }

    private var cancelledMessage: String {
        guard let expiresAt = appState.subscriptionExpiresAt else { return "Your membership is cancelled and won’t renew." }
        return "Your membership is cancelled and won’t renew. Premium stays on until \(formattedDate(expiresAt))."
    }

    private var appleMembershipActions: some View {
        VStack(alignment: .leading, spacing: 12) {
            // Apple's in-app sheet; unlike the App Store account page it also works with Xcode StoreKit test purchases.
            Button {
                isManagingAppleSubscription = true
            } label: {
                Label("Manage or cancel subscription", systemImage: "creditcard")
                    .frame(maxWidth: .infinity)
            }
            .buttonStyle(.borderedProminent)

            Button("Restore Apple purchases") {
                Task { await appState.restoreApplePurchases(clerk: clerk) }
            }
            .disabled(appState.isPurchasingAppleSubscription)

            if let applePurchaseMessage = appState.applePurchaseMessage {
                Text(applePurchaseMessage).font(.footnote).foregroundStyle(.secondary)
            }
        }
    }

    @ViewBuilder
    private var currentMembership: some View {
        VStack(alignment: .leading, spacing: 10) {
            Label("Your membership", systemImage: appState.isPremiumSubscriber ? "crown.fill" : "person.crop.circle")
                .font(.display(18)).foregroundStyle(Theme.accent)
            Divider()
            if appState.isCheckingSubscription {
                ProgressView("Checking membership")
            } else if appState.subscriptionPlan != nil {
                LabeledContent("Plan", value: appState.isPremiumSubscriber ? appState.planDisplayName : "Free")
                LabeledContent("Status", value: appState.isPremiumSubscriber ? "Active" : "Not subscribed")
                if let expiresAt = appState.subscriptionExpiresAt, appState.isPremiumSubscriber {
                    if appState.subscriptionCancelAtPeriodEnd {
                        LabeledContent("Access through", value: formattedDate(expiresAt))
                    } else if let pendingPlan = appState.pendingApplePlan {
                        LabeledContent("Next renewal", value: "\(formattedDate(expiresAt)) as \(pendingPlan)")
                    } else {
                        LabeledContent("Next renewal", value: formattedDate(expiresAt))
                    }
                }
            } else {
                Text(statusError ?? "Membership status is unavailable.")
                    .font(.subheadline)
                    .foregroundStyle(.secondary)
                Button("Check again") { Task { await refreshStatus() } }
            }
        }
        .padding(16)
        .frame(maxWidth: .infinity, alignment: .leading)
        .cardBackground()
    }

    private func refreshStatus() async {
        statusError = nil
        do {
            try await appState.refreshSubscriptionStatus(clerk: clerk)
        } catch where !error.isCancellation {
            statusError = "Could not load membership status. Pull to refresh or try again."
        } catch {}
    }

    private func cancelMembership() async {
        isUpdatingSubscription = true
        defer { isUpdatingSubscription = false }
        do {
            try await appState.cancelSubscription(clerk: clerk)
        } catch {
            statusError = "Could not cancel your membership. Please try again."
        }
    }

    /// The server sends ISO 8601 dates with milliseconds (e.g. 2026-11-22T02:09:37.446Z), which the default parser rejects.
    private func formattedDate(_ value: String) -> String {
        let parser = ISO8601DateFormatter()
        parser.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
        guard let date = parser.date(from: value) ?? ISO8601DateFormatter().date(from: value) else { return value }
        return date.formatted(date: .long, time: .omitted)
    }
}

struct AboutView: View {
    private var version: String {
        let release = Bundle.main.object(forInfoDictionaryKey: "CFBundleShortVersionString") as? String ?? "—"
        let build = Bundle.main.object(forInfoDictionaryKey: "CFBundleVersion") as? String ?? "—"
        return "\(release) (\(build))"
    }

    var body: some View {
        List {
            Section {
                VStack(alignment: .leading, spacing: 10) {
                    Label("WaterWays Canada", systemImage: "water.waves")
                        .font(.display(20))
                        .foregroundStyle(Theme.accent)
                    Text("Track water levels, flow and weather at monitoring stations across Canada.")
                        .foregroundStyle(Theme.ink2)
                }
                .padding(.vertical, 6)
                LabeledContent("Version", value: version).textSelection(.enabled)
                Link("Privacy policy", destination: NativeSubscriptionProducts.privacyPolicyURL)
                Link("Terms of use", destination: NativeSubscriptionProducts.termsOfUseURL)
            }
            .listRowBackground(Theme.surface)
            Section("Water readings and weather alerts") {
                Text("Water data, records and weather alerts come from Environment and Climate Change Canada (Water Survey of Canada and the Meteorological Service of Canada). Contains information licensed under the Open Government Licence – Canada.")
                    .font(.subheadline).foregroundStyle(Theme.ink2)
                Link("Open Government Licence – Canada", destination: URL(string: "https://open.canada.ca/en/open-government-licence-canada")!)
            }
            .listRowBackground(Theme.surface)
            Section("Forecasts and pressure") {
                Text("Weather data by Open-Meteo.com, licensed under CC BY 4.0.")
                    .font(.subheadline).foregroundStyle(Theme.ink2)
                Link("Open-Meteo", destination: URL(string: "https://open-meteo.com/")!)
            }
            .listRowBackground(Theme.surface)
        }
        .themedList()
        .textCase(nil)
        .navigationTitle("About WaterWays")
        .navigationBarTitleDisplayMode(.inline)
    }
}

extension String {
    var nilIfEmpty: String? { isEmpty ? nil : self }
}
