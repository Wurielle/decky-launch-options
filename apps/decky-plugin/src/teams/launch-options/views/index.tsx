import { DialogBody, SidebarNavigation, SteamSpinner } from "@decky/ui"
import { useMachine } from "@zag-js/react"
import {
  connectMasterDetail,
  masterDetailMachine,
} from "launch-options-core/machines"
import { FaPlus, FaTerminal } from "react-icons/fa"
import { usePlugin } from "../../../components/plugin-provider"
import {
  CreateLaunchOptionContent,
  useCreateLaunchOption,
} from "../../../components/create-launch-option-form"
import { UpdateLaunchOptionForm } from "../../../components/update-launch-option-form"
import { managerItemKey, routes } from "launch-options-core/shared"

export function LaunchOptionsPage() {
  const { settings, loading } = usePlugin()
  const api = connectMasterDetail(
    useMachine(masterDetailMachine, { settings, collection: "launchOptions" }),
  )
  // Optimistic additions and rollbacks remount the keyed sidebar.
  const create = useCreateLaunchOption()
  if (loading) return <SteamSpinner width="100%" height="100%" />

  const route = routes.launchOptionsManagerItem
  return (
    <SidebarNavigation
      key={api.navKey}
      title={"Launch options"}
      showTitle={true}
      disableRouteReporting={true}
      page={route(api.isNew ? "new" : managerItemKey(api.selectedId))}
      onPageRequested={(page) =>
        api.select(
          api.items.find(({ id }) => route(managerItemKey(id)) === page)?.id ??
            null,
        )
      }
      pages={[
        {
          icon: <FaPlus />,
          title: "New launch option",
          identifier: "new-launch-option",
          route: route("new"),
          content: (
            <DialogBody>
              <CreateLaunchOptionContent api={create} />
            </DialogBody>
          ),
        },
        ...api.items.map(({ id, title }) => ({
          icon: <FaTerminal />,
          title,
          identifier: managerItemKey(id),
          route: route(managerItemKey(id)),
          content: (
            <DialogBody>
              <UpdateLaunchOptionForm
                key={id}
                id={id}
                commonOnly={false}
                syncCommonFields={false}
              />
            </DialogBody>
          ),
        })),
      ]}
    />
  )
}
