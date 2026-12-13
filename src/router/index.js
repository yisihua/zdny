import { createRouter, createWebHashHistory } from 'vue-router'
import MainLayout from '@/layouts/MainLayout.vue'
import { canShowPage } from '@/views/system/permissions.js'

const pageCodeByRoute = {
  agent: 'page:agent',
  data: 'page:data',
  system: 'page:system',
}

const router = createRouter({
  history: createWebHashHistory(),
  routes: [
    {
      path: '/login',
      name: 'login',
      component: () => import('@/components/login/index.vue'),
      meta: { titleKey: 'login.page', public: true },
    },
    {
      path: '/',
      component: MainLayout,
      redirect: '/agent',
      children: [
        {
          path: 'agent',
          name: 'agent',
          component: () => import('@/views/agent/index.vue'),
          meta: { titleKey: 'nav.agent' },
        },
        {
          path: 'data',
          name: 'data',
          component: () => import('@/views/data/index.vue'),
          meta: { titleKey: 'nav.data' },
        },
        {
          path: 'system',
          name: 'system',
          component: () => import('@/views/system/index.vue'),
          meta: { titleKey: 'nav.system' },
        },
      ],
    },
    {
      path: '/:pathMatch(.*)*',
      redirect: '/agent',
    },
  ],
})

router.beforeEach((to) => {
  if (to.meta.public || to.name === 'login') return true
  if (!localStorage.getItem('token')) return { name: 'login' }
  const code = pageCodeByRoute[to.name]
  if (!code || canShowPage(code)) return true
  const fallback = Object.keys(pageCodeByRoute).find((name) => canShowPage(pageCodeByRoute[name]))
  if (fallback && fallback !== to.name) return { name: fallback }
  return true
})

export default router
