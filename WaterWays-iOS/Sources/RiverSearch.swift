import SwiftUI

/// The Explore search field, set on the animated river.
struct RiverSearchField: View {
    @Binding var text: String
    var focused: FocusState<Bool>.Binding
    let searching: Bool
    @ScaledMetric(relativeTo: .body) private var height: CGFloat = 68

    var body: some View {
        HStack(spacing: 4) {
            HStack(spacing: 10) {
                Image(systemName: "magnifyingglass")
                    .font(.system(size: 18, weight: .semibold))
                    .accessibilityHidden(true)
                TextField("Search", text: $text, prompt: Text("Search rivers and stations").foregroundStyle(.white))
                    .font(.system(size: 17, weight: .medium))
                    .tint(.white)
                    .focused(focused)
                    .submitLabel(.search)
                    .textInputAutocapitalization(.words)
                    .autocorrectionDisabled()
                    .accessibilityLabel("Search a river, lake or station")
                if !text.isEmpty {
                    Button {
                        text = ""
                        focused.wrappedValue = true
                    } label: {
                        Image(systemName: "xmark.circle.fill").frame(width: 44, height: 44)
                    }
                    .accessibilityLabel("Clear search")
                }
            }
            .frame(maxWidth: .infinity, minHeight: height)
            .contentShape(Rectangle())
            .onTapGesture { focused.wrappedValue = true }

            Button("Cancel") {
                focused.wrappedValue = false
                text = ""
            }
            .font(.body.weight(.medium))
            .fixedSize()
            .frame(minHeight: 44)
            .opacity(searching ? 1 : 0)
            .allowsHitTesting(searching)
            .accessibilityHidden(!searching)
            .frame(width: searching ? nil : 0, alignment: .trailing)
        }
        .foregroundStyle(.white)
        .shadow(color: Theme.petrol.opacity(0.9), radius: 2, y: 1)
        .padding(.horizontal, 20)
        .background(alignment: .bottom) {
            RiverWater(focused: searching, joinsLandscape: true)
                .frame(height: height + 46)
                .overlay(alignment: .bottom) {
                    Theme.petrol.opacity(searching ? 0.74 : 0)
                        .frame(height: height)
                        .mask(LinearGradient(colors: [.clear, .black, .black], startPoint: .top, endPoint: .center))
                }
                .allowsHitTesting(false)
        }
    }
}

struct SearchRequest: Equatable {
    let query: String
    let retry: Bool
}

/// Show matching names as soon as they arrive, then add each station’s latest reading.
struct RiverSearchState {
    enum Status { case idle, done, failed }

    static let minimumLength = 2

    var status = Status.idle
    var rivers: [SearchResult] = []
    var stations: [SearchResult] = []
    var readings = LatestReadings(readings: [:], lastReported: [:])

    /// Runs inside `.task(id:)`, so a newer query cancels this one.
    @MainActor
    static func run(_ text: String) async -> RiverSearchState {
        do {
            try await Task.sleep(for: .milliseconds(250))
            async let rivers = APIClient.searchRivers(query: text)
            async let stations = APIClient.searchStations(query: text)
            return RiverSearchState(status: .done, rivers: try await rivers, stations: try await stations)
        } catch {
            return RiverSearchState(status: .failed)
        }
    }
}

struct RiverSearchPanel: View {
    let state: RiverSearchState
    let query: String
    let retry: () -> Void
    @State private var allRivers = false
    @State private var allStations = false

    var body: some View {
        VStack(alignment: .leading, spacing: 0) {
            if state.status == .failed {
                message("Search isn’t working right now", detail: "Check your connection and try again.")
                Button("Try again", action: retry).padding(.horizontal, 12).frame(minHeight: 44)
            } else if state.rivers.isEmpty && state.stations.isEmpty {
                if state.status == .done {
                    message("No rivers or stations match “\(query)”", detail: "Try a shorter name or a nearby town.")
                } else {
                    ProgressView("Searching…").frame(maxWidth: .infinity).padding()
                }
            } else {
                if !state.rivers.isEmpty {
                    group("Rivers", count: state.rivers.count, limit: 3, expanded: $allRivers)
                    ForEach(state.rivers.prefix(allRivers ? state.rivers.count : 3)) { river in
                        NavigationLink {
                            RiverLoaderView(name: river.stationName, province: river.province)
                        } label: {
                            row(icon: "water.waves", name: river.stationName.displayTitle) {
                                Text(Province.name(for: river.province))
                            } trailing: {
                                EmptyView()
                            }
                        }
                        .buttonStyle(SearchRowButtonStyle())
                    }
                }
                if !state.stations.isEmpty {
                    group("Stations", count: state.stations.count, limit: 5, expanded: $allStations)
                    ForEach(state.stations.prefix(allStations ? state.stations.count : 5)) { station in
                        NavigationLink {
                            StationDetailView(station: station.station)
                        } label: {
                            row(icon: "drop", name: station.stationName.displayTitle) {
                                Text("\(station.province)  \(station.stationID)")
                            } trailing: {
                                if let reading = state.readings.readings[station.stationID],
                                   let lead = LeadReading(reading: reading, trend: state.readings.trends[station.stationID]) {
                                    VStack(alignment: .trailing, spacing: 2) {
                                        ReadingNumber(value: lead.formatted, unit: lead.unit, size: 18)
                                        ChangeLabel(lead: lead)
                                    }
                                }
                            }
                        }
                        .buttonStyle(SearchRowButtonStyle())
                    }
                }
            }
        }
        .padding(6)
        .cardBackground(cornerRadius: 16)
        .onChange(of: query) {
            allRivers = false
            allStations = false
        }
    }

    private func group(_ title: String, count: Int, limit: Int, expanded: Binding<Bool>) -> some View {
        HStack {
            Text(title)
                .font(.display(17, relativeTo: .headline))
                .foregroundStyle(Theme.ink2)
                .accessibilityAddTraits(.isHeader)
            Spacer()
            if count > limit {
                Button(expanded.wrappedValue ? "Show fewer" : "Show \(count)") {
                    expanded.wrappedValue.toggle()
                }
                .font(.subheadline.weight(.semibold))
                .frame(minHeight: 44)
            }
        }
        .padding(.horizontal, 12)
        .frame(minHeight: 40)
    }

    private func message(_ title: String?, detail: String) -> some View {
        VStack(alignment: .leading, spacing: 4) {
            if let title { Text(title).font(.system(size: 15, weight: .semibold)).foregroundStyle(Theme.ink) }
            Text(detail).font(.system(size: 13.5)).foregroundStyle(Theme.ink2)
        }
        .padding(.horizontal, 12)
        .padding(.vertical, 14)
        .frame(maxWidth: .infinity, alignment: .leading)
    }

    private func row<Sub: View, Trailing: View>(
        icon: String, name: String, @ViewBuilder sub: () -> Sub, @ViewBuilder trailing: () -> Trailing
    ) -> some View {
        HStack(spacing: 10) {
            Image(systemName: icon)
                .font(.system(size: 14, weight: .semibold))
                .foregroundStyle(Theme.accent)
                .frame(width: 32, height: 32)
                .background(Theme.accentSoft, in: RoundedRectangle(cornerRadius: 9))
                .accessibilityHidden(true)
            VStack(alignment: .leading, spacing: 2) {
                Text(highlighted(name)).font(.system(size: 16)).foregroundStyle(Theme.ink)
                sub().font(.system(size: 12.5)).foregroundStyle(Theme.ink3)
            }
            .frame(maxWidth: .infinity, alignment: .leading)
            trailing()
        }
        .padding(.horizontal, 10)
        .padding(.vertical, 8)
    }

    /// The matched part of the name in bold.
    private func highlighted(_ name: String) -> AttributedString {
        var text = AttributedString(name)
        if let range = text.range(of: query, options: .caseInsensitive) {
            text[range].font = .system(size: 16, weight: .bold)
        }
        return text
    }
}

private struct SearchRowButtonStyle: ButtonStyle {
    func makeBody(configuration: Configuration) -> some View {
        configuration.label
            .contentShape(Rectangle())
            .background(configuration.isPressed ? Theme.sunk : .clear, in: RoundedRectangle(cornerRadius: 11))
    }
}

extension Province {
    static func name(for code: String) -> String {
        all.first { $0.code == code.uppercased() }?.name ?? code
    }
}

/// A river found by search: its stations come from the province's river list.
struct RiverLoaderView: View {
    let name: String
    let province: String
    @State private var stations: [RiverStation]?
    @State private var errorMessage: String?

    var body: some View {
        Group {
            if let stations, !stations.isEmpty {
                RiverDetailView(name: name, province: province, stations: stations)
            } else if stations != nil {
                ContentUnavailableView("No stations found", systemImage: "water.waves")
            } else if let errorMessage {
                ErrorState(message: errorMessage, retry: load)
            } else {
                ProgressView()
            }
        }
        .background(Theme.bg)
        .navigationTitle(Province.name(for: province))
        .navigationBarTitleDisplayMode(.inline)
        .task { await load() }
    }

    @MainActor
    private func load() async {
        errorMessage = nil
        guard let place = Province.all.first(where: { $0.code == province.uppercased() }) else {
            stations = []
            return
        }
        do {
            let rivers = try await APIClient.rivers(in: place)
            stations = rivers.first { $0.key.caseInsensitiveCompare(name) == .orderedSame }?.value ?? []
        } catch {
            errorMessage = error.localizedDescription
        }
    }
}
